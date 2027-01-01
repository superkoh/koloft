import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { agentManifest } from '../../src/core/agent/registry'
import { nudgeWords } from '../../src/plugins/sessions/main/stoppedNudge'
import { asksTheOwner, ATTENTION_REASON } from '../../src/shared/types'
import {
  test,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  osOutlets,
  ownerIsAtTheMac,
  ownerWatchesTheWindow,
  pendingAttention,
  quitAndClose
} from './helpers/app'
import { installCodex, seedSettings, type E2EEnv } from './helpers/env'
import { AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS } from './helpers/handOver'
import { defaultControlDir } from '../../src/main/remote/ssh'
import { mirrorHookDir } from '../../src/main/remote/paths'
import {
  addWorkspace,
  centerTerm,
  forceCloseItsOneRowWithNoTab,
  machineAndItsOneRowShown,
  newSessionInWith,
  ONE_SESSION_WILL_BE_CLOSED,
  removeWorkspaceConfirming,
  runIn,
  sendShortcut,
  startSessionIn,
  terminalText,
  termIds,
  waitBooted,
  wsGroup,
  wsRows
} from './helpers/p1'
import { koloftOpensAgainWithNoTabToTakeBack } from './helpers/restartTabs'
import {
  dockerAvailable,
  freezeMachine,
  installFakeCodexOnTarget,
  installLabSsh,
  remoteKeyFor,
  runOnTarget,
  startSshLab,
  stopSshLab,
  thawMachine,
  type LabAlias,
  type SshLab
} from './helpers/docker'

const BACKGROUND_CONNECT_MS = 45_000
const A_TURN_THROUGH_THE_MIRROR_MS = 60_000
const A_TAB_THAT_COULD_NOT_START_SAYS_SO_MS = 90_000
const KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS = 45_000
const SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS = 120_000
const CONNECTION_LOST = '[Koloft] connection lost, reconnecting'
const TYPED_WORDS_MAY_NOT_HAVE_ARRIVED = 'What you typed last may not have reached the machine.'
const OUTPUT_ALREADY_ON_ITS_WAY_HAS_LANDED_MS = 3_000
const TYPED_INTO_THE_SILENT_LINE = 'please also run the tests'
const COULD_NOT_PUSH = '[Koloft] could not connect or push files'
const LAB_CODEX_TOKEN = 'mac-token-for-the-lab'
const SESSIONS_ON_KOLOFTS_TMUX =
  "tmux -L koloft list-sessions -F '#{session_name}' 2>/dev/null || true"
const PANES_ON_KOLOFTS_TMUX = "tmux -L koloft list-panes -a -F '#{pane_pid}' 2>/dev/null || true"
const TAB_SCRIPTS_RUNNING = "ps -eo args= | grep -e '[.]sh run' -e '[.]sh attach' || true"
const TAB_SCRIPTS_ATTACHING = "ps -eo args= | grep -c '[.]sh attach' || true"
const CODEX_SERVERS_LISTENING = "ps -eo pid=,args= | grep -e '[-]-listen' || true"
const CODEX_RELAYS = "ps -eo pid=,args= | grep 'app-server [p]roxy' || true"
const CODEX_SERVER_PID_FILES =
  'ls .koloft/cx/*/ 2>/dev/null | grep -v "^side[.]pid$" | grep -c "[.]pid$" || true'
const CUT_EVERY_SSH_CONNECTION_OF = (user: string): string =>
  `pkill -u ${user} -f '^sshd(-session)?: ${user}' || true`
const NO_TAB_FILES_CAN_LAND = 'mkdir -p .koloft/tabs && chmod 555 .koloft/tabs'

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
  beforeLaunch?: (lab: SshLab) => void
): Promise<void> {
  seedSettings(env, { hintsOff: true })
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

const tmuxSessionsOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, SESSIONS_ON_KOLOFTS_TMUX))

const tmuxPanesOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, PANES_ON_KOLOFTS_TMUX))

const tabScriptsRunningOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, TAB_SCRIPTS_RUNNING))

const codexServersOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, CODEX_SERVERS_LISTENING)).map((line) => line.trim().split(/\s+/)[0])

const codexRelaysOn = (lab: SshLab, user: string): string[] =>
  lines(runOnTarget(lab, user, CODEX_RELAYS)).map((line) => line.trim().split(/\s+/)[0])

const codexServerPidFilesOn = (lab: SshLab, user: string): string =>
  runOnTarget(lab, user, CODEX_SERVER_PID_FILES).trim()

async function addMachine(page: Page, alias: LabAlias, user: string): Promise<void> {
  expect((await addWorkspace(page, remoteKeyFor(alias, user))).code).toBe('added')
  await expect(wsGroup(page, alias).locator('.ws-conn')).toHaveClass(/\bon\b/, {
    timeout: BACKGROUND_CONNECT_MS
  })
}

const rowOfTab = (page: Page, tabId: string): Locator =>
  page.locator(`.ws .ws-tab[data-tab-id="${tabId}"]`)

const screenOf = (page: Page, tabId: string, timeout: number): ReturnType<typeof expect.poll> =>
  expect.poll(() => terminalText(page, tabId), { timeout })

async function boundClaude(page: Page): Promise<{ tabId: string; sessionId: string }> {
  let found: { tabId: string; sessionId: string } | undefined
  await expect
    .poll(
      async () => {
        const all = await page.evaluate(() => window.api.sessions.list())
        found = all.find((s) => s.backendId === 'claude' && s.alive && s.sessionId)
        return !!found
      },
      { timeout: 90_000 }
    )
    .toBe(true)
  return found!
}

async function claudeTabOnKtKey(
  page: Page,
  withWorkspaceDefaults = false
): Promise<{ tabId: string; sessionId: string }> {
  await addMachine(page, 'kt-key', 'kuser')
  if (withWorkspaceDefaults) await workspaceDefaultsWritten(page, 'kt-key')
  await startSessionIn(page, 'kt-key', { remote: true })
  const bound = await boundClaude(page)
  await expect(rowOfTab(page, bound.tabId)).toHaveClass(/\bst-waiting\b/, {
    timeout: A_TURN_THROUGH_THE_MIRROR_MS
  })
  return bound
}

async function workspaceDefaultsWritten(page: Page, wsName: string): Promise<void> {
  await page.locator('.ws-head', { hasText: wsName }).click({ button: 'right' })
  await page.locator('.menu .mi', { hasText: 'Session defaults…' }).click()
  const dlg = page.getByRole('dialog', { name: 'Session defaults' })
  await dlg.getByRole('textbox', { name: 'Instructions' }).fill(OWNER_TEXT_WRITTEN)
  await dlg.locator('.btn-primary', { hasText: 'Save' }).click()
  await expect(dlg).toHaveCount(0)
}

const textFilesOfTabOn = (lab: SshLab, user: string, tabId: string): string[] =>
  lines(runOnTarget(lab, user, 'ls -A .koloft/tabs'))
    .filter((name) => name.startsWith(`${tabId}.`) && /\.(json|md)$/.test(name))
    .sort()

const ONLY_ITS_SETTINGS = (tabId: string): string[] => [`${tabId}.interrupt.json`, `${tabId}.json`]

const OWNER_TEXT_WRITTEN = 'Answer in plain words.'

const claudesHandedTheOwnerTextOn = (lab: SshLab, user: string): number =>
  lines(runOnTarget(lab, user, 'ps -eo args= || true')).filter(
    (args) => args.includes('--append-system-prompt ') && args.includes(OWNER_TEXT_WRITTEN)
  ).length

async function claudeAnswersOnScreen(page: Page, tabId: string, words: string): Promise<void> {
  await runIn(page, centerTerm(page), `/answer ${words}`)
  await screenOf(page, tabId, A_TURN_THROUGH_THE_MIRROR_MS).toContain(
    `[fake-claude] answered: ${words}`
  )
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

function installCodexSignedInForTheLab(env: E2EEnv): void {
  installCodex(
    env,
    JSON.stringify({ tokens: { access_token: LAB_CODEX_TOKEN, account_id: 'lab' } })
  )
}

async function codexTabOnKtKey(page: Page): Promise<string> {
  await addMachine(page, 'kt-key', 'kuser')
  await newSessionInWith(page, 'kt-key', 'Codex')
  await expect(wsRows(page, 'kt-key').filter({ hasText: 'Codex fixture session' })).toHaveClass(
    /st-waiting/,
    { timeout: 120_000 }
  )
  return (await page.evaluate(() => window.api.sessions.list())).find(
    (s) => s.backendId === 'codex' && s.alive
  )!.tabId
}

async function koloftHelpAnswersInCodexTab(page: Page, tabId: string): Promise<void> {
  const before = (await terminalText(page, tabId)).length
  await page.evaluate(
    ([id, typed]) => window.api.terminal.write(id, typed),
    [tabId, '/koloft help\r']
  )
  await expect
    .poll(
      async () =>
        /koloft exit=(\d+)[\s\S]*Codex done/.exec(
          (await terminalText(page, tabId)).slice(before)
        )?.[1],
      { timeout: KOLOFT_ON_THE_MACHINE_WAITS_UP_TO_30S_PLUS_ROOM_MS }
    )
    .toBe('0')
}

const A_QUESTION_OF_ITS_OWN = '/ask Ship it?|Yes|No'
const SEVERAL_MIRROR_PULLS_MS = 30_000
const LEFT_ALONE_BEFORE_A_NUDGE_MS = 3_000
const THE_QUESTION_A_NUDGE_HAS_IT_ASK = '/ask Next step?|Go on|Close it'
const A_DIALOG_ON_SCREEN = '[fake-claude] dialog on screen'

const ASK_AGAIN_WORDS = JSON.stringify(
  nudgeWords({ ask: 'again' }, agentManifest('claude').questionToolName)
).slice(1, -1)

const timesHandedItsQuestion = (lab: SshLab): number =>
  runOnTarget(lab, 'kuser', 'cat fake-claude-peer.jsonl 2>/dev/null || true').split(ASK_AGAIN_WORDS)
    .length - 1

const claudesResumingOn = (lab: SshLab, sessionId: string): number =>
  lines(runOnTarget(lab, 'kuser', 'ps -eo args= || true')).filter(
    (args) => args.includes('/usr/local/bin/claude') && args.includes(`--resume ${sessionId}`)
  ).length

const reportsOfTabOn = (lab: SshLab, tabId: string): string[] =>
  lines(runOnTarget(lab, 'kuser', 'ls -A .koloft/hook-sessions 2>/dev/null || true')).filter(
    (name) => name === `${tabId}.json` || name === `${tabId}.status.jsonl`
  )

const tabFolderOnThisMac = (env: E2EEnv, tabId: string): string =>
  path.join(env.userData, 'remote', 'tabs', tabId)

test.describe('how a Claude Code and a Codex session on a real sshd machine behind a jump host end, drop and come back (Docker)', () => {
  // PLATFORM§35 ADR-0044
  // CC§5
  test('E-SSH-E1: closing a Claude Code tab ends its tmux session on the machine and every process of the tab there; while claude runs the tab has no prompt file of its own there, its owner text gone since claude started; its settings stay there, and its row stays, cold', async ({
    env
  }) => {
    await withLab(env, async ({ app, page, lab }) => {
      const { tabId, sessionId } = await claudeTabOnKtKey(page, true)
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])
      expect(tabScriptsRunningOn(lab, 'kuser').length).toBeGreaterThan(0)
      expect(claudesHandedTheOwnerTextOn(lab, 'kuser')).toBeGreaterThan(0)
      expect(textFilesOfTabOn(lab, 'kuser', tabId)).toEqual(ONLY_ITS_SETTINGS(tabId))

      await sendShortcut(app, 'shortcut:close-tab')
      await expect
        .poll(() => [tmuxSessionsOn(lab, 'kuser'), tabScriptsRunningOn(lab, 'kuser')], {
          timeout: 30_000
        })
        .toEqual([[], []])
      expect(textFilesOfTabOn(lab, 'kuser', tabId)).toEqual(ONLY_ITS_SETTINGS(tabId))
      await expect(wsRows(page, 'kt-key')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    })
  })

  // PLATFORM§33 PLATFORM§35
  test('E-SSH-E2: when the ssh connection to the machine drops, a Claude Code tab attaches again to the same claude, still running in tmux there with its settings still there, and the next prompt is answered', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      const { tabId, sessionId } = await claudeTabOnKtKey(page, true)
      await claudeAnswersOnScreen(page, tabId, 'before the drop')
      const panes = tmuxPanesOn(lab, 'kuser')
      expect(panes).toHaveLength(1)
      expect(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim()).toBe('0')

      runOnTarget(lab, 'kuser', CUT_EVERY_SSH_CONNECTION_OF('kuser'))
      await expect
        .poll(() => runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim(), {
          timeout: BACKGROUND_CONNECT_MS
        })
        .toBe('1')
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      expect(textFilesOfTabOn(lab, 'kuser', tabId)).toEqual(ONLY_ITS_SETTINGS(tabId))

      await claudeAnswersOnScreen(page, tabId, 'after the drop')
    })
  })

  // PLATFORM§33 PLATFORM§35
  test('E-SSH-E20: when the machine freezes until ssh gives the silent connection up, a Claude Code tab says the connection was lost and it is reconnecting, lists what was typed meanwhile as what may not have arrived, and the dot goes off; once the machine runs again the tab attaches by itself to the same claude, the dot comes back on, the list is gone, Koloft has sent none of those words again, and the next prompt is answered', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab }) => {
      const { tabId, sessionId } = await claudeTabOnKtKey(page)
      const dot = wsGroup(page, 'kt-key').locator('.ws-conn')
      const panes = tmuxPanesOn(lab, 'kuser')
      expect(panes).toHaveLength(1)

      freezeMachine(lab)
      try {
        await page.waitForTimeout(OUTPUT_ALREADY_ON_ITS_WAY_HAS_LANDED_MS)
        await runIn(page, centerTerm(page), TYPED_INTO_THE_SILENT_LINE)
        await screenOf(page, tabId, SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS).toContain(
          CONNECTION_LOST
        )
        const reconnecting = await terminalText(page, tabId)
        expect(reconnecting).toContain(TYPED_WORDS_MAY_NOT_HAVE_ARRIVED)
        expect(reconnecting).toContain(TYPED_INTO_THE_SILENT_LINE)
        await expect(dot).not.toHaveClass(/\bon\b/, {
          timeout: SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS
        })
      } finally {
        thawMachine(lab)
      }

      await expect
        .poll(() => runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim(), {
          timeout: SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS
        })
        .toBe('1')
      await expect(dot).toHaveClass(/\bon\b/, {
        timeout: SSH_GIVES_UP_A_SILENT_MACHINE_AFTER_60S_PLUS_ROOM_MS
      })
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      await claudeAnswersOnScreen(page, tabId, 'after the freeze')
      expect(await terminalText(page, tabId)).not.toContain(TYPED_INTO_THE_SILENT_LINE)
      const transcript = runOnTarget(
        lab,
        'kuser',
        `cat .claude/projects/-home-kuser-proj/${sessionId}.jsonl`
      )
      expect(transcript).toContain('after the freeze')
      expect(transcript).not.toContain(TYPED_INTO_THE_SILENT_LINE)
    })
  })

  // PLATFORM§35
  test('E-SSH-E3: a Claude Code tab on the machine keeps its claude running in tmux there while Koloft is closed, with its settings still there; the reopened Koloft attaches to that same claude, never a second one, and the next prompt is answered', async ({
    env
  }) => {
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      const { tabId: firstTab, sessionId } = await claudeTabOnKtKey(firstWindow, true)
      const panes = tmuxPanesOn(lab, 'kuser')
      expect(panes).toHaveLength(1)

      await quitKoloft()
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      expect(textFilesOfTabOn(lab, 'kuser', firstTab)).toEqual(ONLY_ITS_SETTINGS(firstTab))

      const page = await openKoloftAgain()
      const row = wsRows(page, 'kt-key')
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 90_000 })
      const reopened = await boundClaude(page)
      expect(reopened.sessionId).toBe(sessionId)
      await row.click()
      await claudeAnswersOnScreen(page, reopened.tabId, 'after the quit')
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      expect(textFilesOfTabOn(lab, 'kuser', firstTab)).toEqual(ONLY_ITS_SETTINGS(firstTab))
      expect(textFilesOfTabOn(lab, 'kuser', reopened.tabId)).toEqual([])
    })
  })

  test('E-SSH-E12: a Claude Code tab on the machine asking a question when Koloft quits is attached to again, shows as asking now, and is not handed its question; once tmux there dies while Koloft is closed, the reopened Koloft starts claude again in a new tmux session and, the tab open, hands it that question, which it asks again', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain, koloftNow }) => {
        const { tabId, sessionId } = await claudeTabOnKtKey(firstWindow)
        await runIn(firstWindow, centerTerm(firstWindow), A_QUESTION_OF_ITS_OWN)
        await expect
          .poll(
            async () =>
              (await pendingAttention(firstWindow)).find((e) => e.tabId === tabId)?.questionInFull,
            { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
          )
          .toBeTruthy()
        runOnTarget(
          lab,
          'kuser',
          `touch fake-claude-resume-runs-no-turn && printf %s '${A_QUESTION_OF_ITS_OWN}' > fake-claude-asks-when-koloft-speaks`
        )

        await quitKoloft()
        const panes = tmuxPanesOn(lab, 'kuser')
        let page = await openKoloftAgain()
        await expect
          .poll(() => Number(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim()), {
            timeout: 90_000
          })
          .toBe(1)
        const row = wsRows(page, 'kt-key')
        await expect(row).toHaveClass(/\bst-approval\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        await ownerWatchesTheWindow(koloftNow(), env)
        const attached = (await row.getAttribute('data-tab-id'))!
        await screenOf(page, attached, A_TURN_THROUGH_THE_MIRROR_MS).toContain('Ship it?')
        await page.waitForTimeout(AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS)
        expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
        expect(timesHandedItsQuestion(lab)).toBe(0)
        await expect(row).not.toHaveClass(/\basked\b/)
        const asksNow = (await pendingAttention(page)).find((e) => e.sessionId === sessionId)
        expect(asksNow?.kind).toBe('approval')
        expect(asksNow?.questionOfANudge).toBeUndefined()

        await quitKoloft()
        runOnTarget(lab, 'kuser', 'tmux -L koloft kill-server')
        page = await openKoloftAgain()
        await expect.poll(() => claudesResumingOn(lab, sessionId), { timeout: 90_000 }).toBe(1)
        expect(Number(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim())).toBe(0)
        await wsRows(page, 'kt-key').click()
        await expect.poll(() => timesHandedItsQuestion(lab), { timeout: 60_000 }).toBe(1)
        await expect
          .poll(
            async () => (await pendingAttention(page)).find((e) => e.sessionId === sessionId)?.kind,
            { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
          )
          .toBe('approval')
      }
    )
  })

  test('E-SSH-E14: a Claude Code tab on the machine asking the question a nudge had it ask when Koloft quits is attached to again, shows as asking now, as the nudge’s question still, and is not told to ask again; once tmux there dies while Koloft is closed, the reopened Koloft starts claude again and, the tab open, tells it to ask again, which it does, as the nudge’s question once more', async ({
    env
  }) => {
    const nudgedAfterOutsideThisCase = env.launchEnv.KOLOFT_NUDGE_AFTER_MS
    env.launchEnv.KOLOFT_NUDGE_AFTER_MS = String(LEFT_ALONE_BEFORE_A_NUDGE_MS)
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      const { tabId, sessionId } = await claudeTabOnKtKey(firstWindow)
      runOnTarget(
        lab,
        'kuser',
        `touch fake-claude-resume-runs-no-turn && printf %s '${THE_QUESTION_A_NUDGE_HAS_IT_ASK}' > fake-claude-asks-when-koloft-speaks`
      )
      await claudeAnswersOnScreen(firstWindow, tabId, 'before the nudge')
      await startSessionIn(firstWindow, 'ws-a')
      await expect
        .poll(
          async () =>
            (await pendingAttention(firstWindow)).find((e) => e.tabId === tabId)?.questionOfANudge,
          { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
        )
        .toBe(true)

      await quitKoloft()
      env.launchEnv.KOLOFT_NUDGE_AFTER_MS = nudgedAfterOutsideThisCase
      const panes = tmuxPanesOn(lab, 'kuser')
      let page = await openKoloftAgain()
      await expect
        .poll(() => Number(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim()), {
          timeout: 90_000
        })
        .toBe(1)
      const row = wsRows(page, 'kt-key')
      await expect(row).toHaveClass(/\bst-approval\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
      ownerIsAtTheMac(env)
      await row.click()
      const attached = (await row.getAttribute('data-tab-id'))!
      await screenOf(page, attached, A_TURN_THROUGH_THE_MIRROR_MS).toContain(A_DIALOG_ON_SCREEN)
      await page.waitForTimeout(AN_ASK_AGAIN_WOULD_HAVE_BEEN_SENT_WITHIN_MS)
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      expect(timesHandedItsQuestion(lab)).toBe(0)
      await expect(row).not.toHaveClass(/\basked\b/)
      expect((await pendingAttention(page)).find((e) => e.sessionId === sessionId)).toMatchObject({
        kind: 'approval',
        questionOfANudge: true
      })

      await quitKoloft()
      runOnTarget(lab, 'kuser', 'tmux -L koloft kill-server')
      page = await openKoloftAgain()
      await expect.poll(() => claudesResumingOn(lab, sessionId), { timeout: 90_000 }).toBe(1)
      expect(Number(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim())).toBe(0)
      await wsRows(page, 'kt-key').click()
      await expect.poll(() => timesHandedItsQuestion(lab), { timeout: 60_000 }).toBe(1)
      await expect
        .poll(async () => (await pendingAttention(page)).find((e) => e.sessionId === sessionId), {
          timeout: A_TURN_THROUGH_THE_MIRROR_MS
        })
        .toMatchObject({ kind: 'approval', questionOfANudge: true })
    })
  })

  test('E-SSH-E13: a Claude Code tab on the machine that asked a question, whose tmux there then died, and that the reopened Koloft started again and handed that question, which it answered, is attached to by the next Koloft with nothing asking: what the dead claude reported under the same tmux name is not shown as a question', async ({
    env
  }) => {
    await withLab(
      env,
      async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain, koloftNow }) => {
        const { tabId, sessionId } = await claudeTabOnKtKey(firstWindow)
        await runIn(firstWindow, centerTerm(firstWindow), A_QUESTION_OF_ITS_OWN)
        await expect
          .poll(
            async () =>
              (await pendingAttention(firstWindow)).find((e) => e.tabId === tabId)?.questionInFull,
            { timeout: A_TURN_THROUGH_THE_MIRROR_MS }
          )
          .toBeTruthy()
        runOnTarget(lab, 'kuser', 'touch fake-claude-resume-runs-no-turn')
        await quitKoloft()
        runOnTarget(lab, 'kuser', 'tmux -L koloft kill-server')

        expect(reportsOfTabOn(lab, tabId)).toHaveLength(2)
        const mirrored = path.join(mirrorHookDir(env.userData, 'kt-key'), `${tabId}.status.jsonl`)
        expect(fs.existsSync(mirrored)).toBe(true)
        let page = await openKoloftAgain()
        await expect.poll(() => claudesResumingOn(lab, sessionId), { timeout: 90_000 }).toBe(1)
        expect(reportsOfTabOn(lab, tabId)).toEqual([])
        await expect
          .poll(() => fs.existsSync(mirrored), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
          .toBe(false)
        await ownerWatchesTheWindow(koloftNow(), env)
        await expect.poll(() => timesHandedItsQuestion(lab), { timeout: 60_000 }).toBe(1)
        const asksTheOwnerNow = async (p: Page): Promise<boolean> =>
          (await pendingAttention(p)).some((e) => e.sessionId === sessionId && asksTheOwner(e))
        await expect
          .poll(() => asksTheOwnerNow(page), { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
          .toBe(false)
        await quitKoloft()
        const LEFT_BY_AN_OLDER_KOLOFT = 'pty-older-1'
        runOnTarget(
          lab,
          'kuser',
          `printf '%s\\n' '{"tabId":"${LEFT_BY_AN_OLDER_KOLOFT}","event":"ask","sessionId":"${sessionId}","tmux":"k-${sessionId}"}' > .koloft/hook-sessions/${LEFT_BY_AN_OLDER_KOLOFT}.status.jsonl`
        )

        page = await openKoloftAgain()
        await expect
          .poll(() => Number(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim()), {
            timeout: 90_000
          })
          .toBe(1)
        expect(reportsOfTabOn(lab, LEFT_BY_AN_OLDER_KOLOFT)).toEqual([])
        const row = wsRows(page, 'kt-key')
        await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: A_TURN_THROUGH_THE_MIRROR_MS })
        await page.waitForTimeout(SEVERAL_MIRROR_PULLS_MS)
        expect(await asksTheOwnerNow(page)).toBe(false)
        expect(
          (await osOutlets(koloftNow())).notifications.filter((n) =>
            n.body.startsWith(ATTENTION_REASON.approval)
          )
        ).toEqual([])
        await expect(row).not.toHaveClass(/\basked\b/)
      }
    )
  })

  test('E-SSH-E9: a Claude Code session left running in tmux on the machine while Koloft was closed, which the reopened Koloft opened no tab for, is counted when its workspace is removed and, once that is confirmed, ended there', async ({
    env
  }) => {
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      const { sessionId } = await claudeTabOnKtKey(firstWindow)
      await quitKoloft()
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])

      koloftOpensAgainWithNoTabToTakeBack(env)
      const page = await openKoloftAgain()
      await machineAndItsOneRowShown(page, 'kt-key')
      expect(await termIds(page)).toEqual([])
      await removeWorkspaceConfirming(page, 'kt-key', ONE_SESSION_WILL_BE_CLOSED)
      await expect
        .poll(() => [tmuxSessionsOn(lab, 'kuser'), tabScriptsRunningOn(lab, 'kuser')], {
          timeout: 30_000
        })
        .toEqual([[], []])
    })
  })

  test('E-SSH-E11: a Claude Code session left running in tmux on the machine while Koloft was closed, which the reopened Koloft opened no tab for, is ended there by Close and Force Close on its row, which then goes cold with no failure toast', async ({
    env
  }) => {
    await withLab(env, async ({ page: firstWindow, lab, quitKoloft, openKoloftAgain }) => {
      const { sessionId } = await claudeTabOnKtKey(firstWindow)
      await quitKoloft()
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([`k-${sessionId}`])

      koloftOpensAgainWithNoTabToTakeBack(env)
      const page = await openKoloftAgain()
      await machineAndItsOneRowShown(page, 'kt-key')
      expect(await termIds(page)).toEqual([])
      await forceCloseItsOneRowWithNoTab(page, 'kt-key')
      await expect
        .poll(() => [tmuxSessionsOn(lab, 'kuser'), tabScriptsRunningOn(lab, 'kuser')], {
          timeout: 30_000
        })
        .toEqual([[], []])
      await expect(wsRows(page, 'kt-key')).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await expectNoToastAtAnyMomentOfAWindow(page)
      expect(await termIds(page)).toEqual([])
    })
  })

  // CC§2
  test('E-SSH-E10: quitting Koloft ends there a Claude Code tab on the machine whose session has no transcript yet, as a local tab ends with Koloft, and keeps running the one that has one', async ({
    env
  }) => {
    await withLab(env, async ({ page, lab, quitKoloft }) => {
      const { sessionId } = await claudeTabOnKtKey(page)
      runOnTarget(lab, 'kuser', 'touch fake-claude-lazy')
      const untouched = await tabOpenedBy(page, async () => {
        await page.locator('.ws-head', { hasText: 'kt-key' }).click({ button: 'right' })
        await page.locator('.menu .mi', { hasText: /^New session/ }).click()
      })
      await screenOf(page, untouched, A_TURN_THROUGH_THE_MIRROR_MS).toContain(
        'bound, no transcript yet'
      )
      expect(tmuxSessionsOn(lab, 'kuser')).toHaveLength(2)

      await quitKoloft()
      await expect
        .poll(() => tmuxSessionsOn(lab, 'kuser'), { timeout: 30_000 })
        .toEqual([`k-${sessionId}`])
    })
  })

  // ADR-0044 PLATFORM§33 PLATFORM§35
  test('E-SSH-E8: after /clear in a Claude Code tab on the machine its tmux session there carries the new session’s name; when the ssh connection then drops, the tab attaches again to that renamed session, and closing the tab ends it', async ({
    env
  }) => {
    await withLab(env, async ({ app, page, lab }) => {
      const { tabId, sessionId } = await claudeTabOnKtKey(page)
      const panes = tmuxPanesOn(lab, 'kuser')
      await runIn(page, centerTerm(page), '/clear')
      await expect
        .poll(() => tmuxSessionsOn(lab, 'kuser').filter((name) => name !== `k-${sessionId}`), {
          timeout: 30_000
        })
        .toHaveLength(1)
      const [renamed] = tmuxSessionsOn(lab, 'kuser')
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([renamed])
      await expect
        .poll(async () => (await boundClaude(page)).sessionId, { timeout: 30_000 })
        .toBe(renamed.slice('k-'.length))
      expect(runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim()).toBe('0')

      runOnTarget(lab, 'kuser', CUT_EVERY_SSH_CONNECTION_OF('kuser'))
      await expect
        .poll(() => runOnTarget(lab, 'kuser', TAB_SCRIPTS_ATTACHING).trim(), {
          timeout: BACKGROUND_CONNECT_MS
        })
        .toBe('1')
      expect(tmuxSessionsOn(lab, 'kuser')).toEqual([renamed])
      expect(tmuxPanesOn(lab, 'kuser')).toEqual(panes)
      await claudeAnswersOnScreen(page, tabId, 'after the drop')
      await expect(rowOfTab(page, tabId)).toHaveClass(/\bst-waiting\b/, {
        timeout: A_TURN_THROUGH_THE_MIRROR_MS
      })

      await sendShortcut(app, 'shortcut:close-tab')
      await expect
        .poll(() => [tmuxSessionsOn(lab, 'kuser'), tabScriptsRunningOn(lab, 'kuser')], {
          timeout: 30_000
        })
        .toEqual([[], []])
    })
  })

  // PLATFORM§3
  for (const [id, agent, name] of [
    ['E-SSH-E4', 'Claude', 'Claude Code'],
    ['E-SSH-E7', 'Codex', 'Codex']
  ] as const)
    test(`${id}: a ${name} start whose files cannot land on the machine says so in its tab, leaves no tmux session and no app-server there, and removes the tab’s folder, which can hold the account’s key, from this Mac`, async ({
      env
    }) => {
      installCodexSignedInForTheLab(env)
      await withLab(
        env,
        async ({ page, lab }) => {
          await addMachine(page, 'kt-key', 'kuser')
          const tabId = await tabOpenedBy(page, () => newSessionInWith(page, 'kt-key', agent))
          await screenOf(page, tabId, A_TAB_THAT_COULD_NOT_START_SAYS_SO_MS).toContain(
            COULD_NOT_PUSH
          )
          await expect.poll(() => fs.existsSync(tabFolderOnThisMac(env, tabId))).toBe(false)
          expect(tmuxSessionsOn(lab, 'kuser')).toEqual([])
          expect(tabScriptsRunningOn(lab, 'kuser')).toEqual([])
          expect(codexServersOn(lab, 'kuser')).toEqual([])
        },
        (lab) => {
          installFakeCodexOnTarget(lab)
          runOnTarget(lab, 'kuser', NO_TAB_FILES_CAN_LAND)
        }
      )
    })

  // ADR-0039 CODEX§16 PLATFORM§33
  test('E-SSH-E5: when the ssh connection to the machine drops, a Codex tab’s relay connects again to the same app-server, still running there, and koloft run by Codex after that answers', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page, lab }) => {
        const tabId = await codexTabOnKtKey(page)
        const servers = codexServersOn(lab, 'kuser')
        expect(servers).toHaveLength(1)
        const relayBeforeTheDrop = codexRelaysOn(lab, 'kuser')
        expect(relayBeforeTheDrop).toHaveLength(1)

        runOnTarget(lab, 'kuser', CUT_EVERY_SSH_CONNECTION_OF('kuser'))
        await expect
          .poll(
            () => {
              const relays = codexRelaysOn(lab, 'kuser')
              return relays.length === 1 && relays[0] !== relayBeforeTheDrop[0]
            },
            { timeout: BACKGROUND_CONNECT_MS }
          )
          .toBe(true)
        expect(codexServersOn(lab, 'kuser')).toEqual(servers)

        await koloftHelpAnswersInCodexTab(page, tabId)
        expect(codexServersOn(lab, 'kuser')).toEqual(servers)
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })

  // ADR-0039
  test('E-SSH-E6: quitting Koloft with a Codex tab on the machine whose turn is over ends its app-server there', async ({
    env
  }) => {
    installCodexSignedInForTheLab(env)
    await withLab(
      env,
      async ({ page, lab, quitKoloft }) => {
        await codexTabOnKtKey(page)
        expect([codexServersOn(lab, 'kuser').length, codexServerPidFilesOn(lab, 'kuser')]).toEqual([
          1,
          '1'
        ])
        await quitKoloft()
        await expect
          .poll(() => [codexServersOn(lab, 'kuser').length, codexServerPidFilesOn(lab, 'kuser')], {
            timeout: 30_000
          })
          .toEqual([0, '0'])
      },
      (lab) => installFakeCodexOnTarget(lab)
    )
  })
})
