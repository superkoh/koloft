import fs from 'fs'
import path from 'path'
import { spawnSync } from 'child_process'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import {
  test,
  everyDialogAndToastFromNowOn,
  expect,
  expectNoToastAtAnyMomentOfAWindow,
  launchApp,
  quitAndClose
} from './helpers/app'
import {
  E2E_CLAUDE_ACCOUNT,
  agySessionCalls,
  installAgy,
  installCodex,
  installFakeGh,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import {
  agyConversationOnceFirstTurnEnded,
  butlerHelperRows,
  butlerRow,
  butlerSessionOnDisk,
  centerTerm,
  discordOnDisk,
  closeMenu,
  FAKE_CODEX_SESSION_TITLE,
  gitInit,
  koloftMessagesIn,
  landsOnTheWorkspaceRow,
  menuItemTexts,
  messagingSocketIn,
  newSessionInWith,
  notesIsland,
  notesOnDisk,
  notesPath,
  openMenu,
  openWorktreeSession,
  processAlive,
  readAllCalls,
  runIn,
  seedJsonl,
  sendShortcut,
  setNextSessionTitle,
  settingsOnDisk,
  startSessionIn,
  switchToRow,
  terminalText,
  transcriptFile,
  waitBooted,
  resumedId,
  waitForAllCalls,
  waitForCalls,
  waitStartupTurnOver,
  wsRows
} from './helpers/p1'
import { codexCalls } from './helpers/codex'
import {
  A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK,
  A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS,
  A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS
} from './helpers/handOver'
import { startFakeDiscord } from './helpers/fakeDiscord'
import { addAccount, cloneOf, withFakeGithubFor } from './helpers/githubAccounts'
import { runGit, setupGitFixture } from './helpers/gitFixture'
import { closeSettings, EXT, openPluginPage, openSettings } from './helpers/extensions'
import {
  breakConnection,
  healConnection,
  installFakeRemote,
  killFakeRemote,
  mirrorProjectDir,
  REMOTE_HOST,
  REMOTE_WS_NAME,
  remoteDir,
  seedRemoteWorkspace
} from './helpers/remote'
import { GLOBAL_SCOPE } from '../../src/shared/scope'

test.setTimeout(120_000)

const CHANNEL_A = 'koloft-all'
const NOT_ON_DISCORD = 'not on Discord'
const NOT_PINNED = 'koloft: pin this workspace in the sidebar first.'
const BUTLER_ROLE_OPENS = "You are Alfred, the owner's butler in Koloft"
const ROWS_RESCAN_AND_PUSH_SETTLE_MS = 1500
const KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS = 80_000
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000
const SHORT_BIND_DEADLINE_MS = 5_000
const DEADLINE_FIRED_SETTLE_MS = 1_500
const A_HELPER_HAS_IT_SQUEEZED = '(FromKoloft:)Theowneraskedforsomething'

function butlerFolder(env: E2EEnv): string {
  return path.join(env.userData, 'conductors', 'global')
}

function firstCodexCall(env: E2EEnv): { sessionId: string; argv: string[]; cwd: string } {
  return JSON.parse(
    fs.readFileSync(path.join(env.home, 'fake-codex-calls.jsonl'), 'utf8').split('\n')[0]
  )
}

function codexServers(env: E2EEnv): { argv: string[]; codexGate: string | null }[] {
  return fs
    .readFileSync(path.join(env.home, 'fake-codex-server-calls.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

function butlerSettingsOf(call: { argv: string[] }): {
  hooks: Record<string, { hooks: { command: string }[] }[] | undefined>
  crossSessionInbound?: string
} {
  return JSON.parse(fs.readFileSync(call.argv[call.argv.indexOf('--settings') + 1], 'utf8'))
}

function gateSays(call: { argv: string[] }, event: unknown): string {
  const commands = (butlerSettingsOf(call).hooks.PreToolUse ?? []).flatMap((e) =>
    e.hooks.map((h) => h.command)
  )
  for (const command of commands) {
    const res = spawnSync('/bin/sh', ['-c', command], {
      input: JSON.stringify(event),
      encoding: 'utf8'
    })
    if (res.stdout !== '') return JSON.parse(res.stdout).hookSpecificOutput.permissionDecision
  }
  return 'no gate'
}

function channelRow(dlg: Locator, name: string): Locator {
  return dlg.locator('.cb-row', {
    has: dlg.page().locator('.wt-name', { hasText: new RegExp(`^#${name}$`) })
  })
}

async function openButler(page: Page): Promise<void> {
  await butlerRow(page).click()
  await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })
}

async function butlerMenu(page: Page): Promise<string[]> {
  await openMenu(page, butlerRow(page))
  return menuItemTexts(page)
}

async function butlerTabId(page: Page, env: E2EEnv): Promise<string> {
  await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length ?? 0).toBeGreaterThan(0)
  const sessions = await page.evaluate(() => window.api.sessions.list())
  const keys = butlerSessionOnDisk(env)?.sessionIds ?? []
  const live = sessions.find((s) => s.alive && keys.includes(s.sessionId))
  if (!live) throw new Error('the butler has no live tab')
  return live.tabId
}

function butlerCalls(env: E2EEnv): ReturnType<typeof readAllCalls> {
  return readAllCalls(env).filter((c) => c.cwd === butlerFolder(env))
}

function shownTermText(page: Page): Promise<string> {
  return page.evaluate(() => {
    const terms =
      (
        window as unknown as {
          __koloftTerms?: Record<
            string,
            {
              element?: HTMLElement
              buffer: {
                active: {
                  length: number
                  getLine(
                    i: number
                  ): { isWrapped: boolean; translateToString(trim?: boolean): string } | undefined
                }
              }
            }
          >
        }
      ).__koloftTerms ?? {}
    for (const t of Object.values(terms)) {
      const wrap = t.element?.closest('.term-island .term-wrap')
      if (!t.element || !wrap || wrap.getClientRects().length === 0) continue
      const b = t.buffer.active
      let text = ''
      for (let i = 0; i < b.length; i++) {
        const line = b.getLine(i)
        if (line) text += (i === 0 || line.isWrapped ? '' : '\n') + line.translateToString(true)
      }
      return text
    }
    return ''
  })
}

async function koloftRun(page: Page, args: string): Promise<{ text: string; exit: number }> {
  const exitLine = /\[fake-(?:claude|codex)\] koloft exit=/
  const exits = async (): Promise<number> => (await shownTermText(page)).split(exitLine).length
  const before = await exits()
  await runIn(page, centerTerm(page), `/koloft ${args}`)
  await expect
    .poll(exits, { timeout: KOLOFT_SHIM_WAITS_UP_TO_60S_ON_A_CLOSE_PLUS_ROOM_MS })
    .toBe(before + 1)
  const parts = (await shownTermText(page)).split(exitLine)
  return { text: parts[parts.length - 2], exit: parseInt(parts[parts.length - 1], 10) }
}

async function koloftSays(page: Page, args: string): Promise<string> {
  return (await koloftRun(page, args)).text
}

function seedNote(env: E2EEnv, scope: string, text: string): void {
  fs.mkdirSync(path.dirname(notesPath(env, scope)), { recursive: true })
  fs.writeFileSync(notesPath(env, scope), text)
}

function peerLines(env: E2EEnv): string {
  const f = path.join(env.home, 'fake-claude-peer.jsonl')
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''
}

function codexLaunchDirs(env: E2EEnv): string[] {
  const f = path.join(env.home, 'fake-codex-calls.jsonl')
  if (!fs.existsSync(f)) return []
  return fs
    .readFileSync(f, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as { cwd: string }).cwd)
}

const HELPER_KINDS = [
  {
    named: 'a Claude Code',
    backend: 'claude',
    install: (): void => {},
    launchedIn: (env: E2EEnv): string[] =>
      readAllCalls(env)
        .slice(1)
        .map((c) => c.cwd)
  },
  { named: 'a Codex', backend: 'codex', install: installCodex, launchedIn: codexLaunchDirs },
  {
    named: 'an Antigravity',
    backend: 'agy',
    install: installAgy,
    launchedIn: (env: E2EEnv): string[] => agySessionCalls(env).map((c) => c.cwd)
  }
] as const

const AGY_EVERYWHERE = {
  assist: { backend: 'agy' },
  sessionMethods: {
    defaultBackend: 'agy',
    enabled: { claude: true, codex: true, agy: true }
  }
}

async function askInPalette(app: ElectronApplication, page: Page, words: string): Promise<void> {
  await sendShortcut(app, 'shortcut:command-palette')
  const ask = page.locator('.modal.palette').getByRole('textbox', { name: 'Ask or jump' })
  await expect(ask).toBeFocused()
  await ask.fill(words)
  await page.keyboard.press('Enter')
}

async function launched(
  env: E2EEnv,
  seed: Record<string, unknown> = {}
): Promise<{ app: ElectronApplication; page: Page; close: () => Promise<void> }> {
  seedSettings(env, { hintsOff: true, ...seed })
  const discord = await startFakeDiscord(env)
  const app = await launchApp(env)
  const page = await app.firstWindow()
  await waitBooted(page)
  return {
    app,
    page,
    close: async () => {
      await quitAndClose(app)
      await discord.close()
    }
  }
}

test.describe('The butler: one global session at the top of the sessions list, kept out of every workspace list', () => {
  // ADR-0029
  test('the butler is the first row of the sessions list, opens in its own folder under userData with no gate and the owner’s skip-permissions setting, stays out of the workspace rows across /clear, and its menu binds, changes and unbinds its one Discord channel', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await expect(page.locator('.isl-sessions .ws-list > .ws-tabs').first()).toHaveClass(
        /\bisl-butler\b/
      )
      await expect(butlerRow(page).locator('.ws-tab-title')).toHaveText('Alfred · Butler')
      await expect(butlerRow(page).locator('.ws-tab-sub')).toHaveText(NOT_ON_DISCORD)
      expect(await butlerMenu(page)).toEqual([
        'Open↩',
        'Rename…',
        'Start a fresh conversation',
        'Bind Discord channel…'
      ])
      await closeMenu(page)

      await openButler(page)
      const call = (await waitForAllCalls(env, 1))[0]
      expect(call.cwd).toBe(butlerFolder(env))
      expect(call.argv.join(' ')).toContain('agent-plugin')
      expect(call.argv).not.toContain('--append-system-prompt')
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
      await expect(notesIsland(page).locator('.wb-title')).toHaveText('Notes · Alfred')
      const write = {
        tool_name: 'Write',
        tool_input: { file_path: path.join(env.workspaces.a, 'x') }
      }
      expect(gateSays(call, write)).toBe('no gate')
      expect(call.argv).toContain('--dangerously-skip-permissions')

      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
      await expect(wsRows(page, 'ws-b')).toHaveCount(0)
      const tabId = await butlerTabId(page, env)

      await page.evaluate((id) => window.api.terminal.write(id, '/clear\r'), tabId)
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(2)
      expect(butlerSessionOnDisk(env)?.lastSessionKey).toBe(butlerSessionOnDisk(env)?.sessionIds[1])
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)

      await openMenu(page, butlerRow(page))
      await page.locator('.menu .mi', { hasText: 'Bind Discord channel…' }).click()
      const dlg = page.getByRole('dialog', { name: 'Bind a Discord channel' })
      await expect(dlg).toBeVisible()
      await channelRow(dlg, CHANNEL_A).click()
      await dlg.locator('.modal-foot .btn-primary').click()
      await expect(dlg).toHaveCount(0)
      await expect
        .poll(() => discordOnDisk(env)?.channel)
        .toEqual({
          guildId: '111',
          channelId: '222',
          name: CHANNEL_A
        })
      await expect(butlerRow(page).locator('.ws-tab-sub')).toHaveText(`#${CHANNEL_A}`)
      expect(await butlerMenu(page)).toEqual([
        'Open↩',
        'Rename…',
        'Start a fresh conversation',
        'Change Discord channel…',
        'Unbind Discord'
      ])

      const lastSession = butlerSessionOnDisk(env)?.lastSessionKey
      await page.locator('.menu .mi', { hasText: 'Unbind Discord' }).click()
      await expect.poll(() => discordOnDisk(env).channel).toBeUndefined()
      await expect(butlerRow(page).locator('.ws-tab-sub')).toHaveText(NOT_ON_DISCORD)
      expect(butlerSessionOnDisk(env)?.lastSessionKey).toBe(lastSession)
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      expect(
        (await page.evaluate(() => window.api.sessions.list())).some((s) => s.tabId === tabId)
      ).toBe(true)
    } finally {
      await close()
    }
  })

  test('without --workspace the butler starts a helper in its own folder: it hangs under the butler row, is told the butler’s goals and to report back, shares the butler’s note, and is no workspace row', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await openButler(page)
      const tabId = await butlerTabId(page, env)
      await page.evaluate(
        (id) => window.api.terminal.write(id, '/koloft session new -- look into the logs\r'),
        tabId
      )
      const [, helper] = await waitForAllCalls(env, 2, 60_000)
      expect(helper.cwd).toBe(butlerFolder(env))
      expect(helper.firstPrompt).toContain("You are Alfred, the owner's butler in Koloft")
      expect(helper.firstPrompt).toContain('This session is not Alfred itself')
      const helperRow = butlerHelperRows(page)
      await expect(helperRow).toHaveCount(1, { timeout: 60_000 })
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
      await expect(wsRows(page, 'ws-b')).toHaveCount(0)
      await helperRow.click()
      await expect(notesIsland(page).locator('.wb-title')).toHaveText('Notes · Alfred')
    } finally {
      await close()
    }
  })

  for (const helper of HELPER_KINDS) {
    test(`${helper.named} helper in the butler’s folder whose tab is closed shows as closed under the butler row, though that folder is no pinned workspace`, async ({
      env
    }) => {
      helper.install(env)
      const { app, page, close } = await launched(env)
      try {
        await openButler(page)
        const start = {
          tabId: await butlerTabId(page, env),
          line: `/koloft session new --backend ${helper.backend} -- look into the logs\r`
        }
        await page.evaluate(({ tabId, line }) => window.api.terminal.write(tabId, line), start)
        const helperRow = butlerHelperRows(page)
        if (helper.backend === 'agy')
          await agyConversationOnceFirstTurnEnded(page, undefined, 60_000)
        await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
        expect(helper.launchedIn(env).map((dir) => fs.realpathSync(dir))).toEqual([
          fs.realpathSync(butlerFolder(env))
        ])
        await switchToRow(page, helperRow)
        await sendShortcut(app, 'shortcut:close-tab')
        await expect(helperRow).toHaveClass(/\bcold\b/)
      } finally {
        await close()
      }
    })
  }

  test('a to-do helper in the butler’s folder ends the way the to-do method says: it reports to the butler, then koloft session close takes its tab and row away for good', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await openButler(page)
      const tabId = await butlerTabId(page, env)
      const butler = (await page.evaluate(() => window.api.sessions.list())).find(
        (s) => s.tabId === tabId
      )!
      await page.evaluate(
        (id) => window.api.terminal.write(id, '/koloft session new -- sort out the to-dos\r'),
        tabId
      )
      const helperRow = butlerHelperRows(page)
      await expect(helperRow).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const helperTab = (await helperRow.getAttribute('data-tab-id'))!
      await switchToRow(page, helperRow)
      expect((await koloftRun(page, 'todo')).exit).toBe(0)
      expect((await koloftRun(page, `session send ${butler.sessionId} Done: 2.`)).exit).toBe(0)
      await expect.poll(() => peerLines(env), { timeout: 60_000 }).toContain('Done: 2.')
      expect((await koloftRun(page, 'session close')).exit).toBe(0)
      await expect(helperRow).toHaveCount(0, { timeout: 30_000 })
      expect(
        (await page.evaluate(() => window.api.sessions.list())).some((s) => s.tabId === helperTab)
      ).toBe(false)
    } finally {
      await close()
    }
  })

  test('Rename… names the butler: its row, the Notes title while it is open and the name on disk change, the old name is kept on disk, and a settings reset keeps both', async ({
    env
  }) => {
    const { page, close } = await launched(env, { fontSize: 17 })
    try {
      await openButler(page)
      await openMenu(page, butlerRow(page))
      await page.locator('.menu .mi', { hasText: 'Rename…' }).click()
      const dlg = page.locator('.modal', { hasText: 'Rename your butler' })
      await expect(dlg).toBeVisible()
      await expect(dlg.getByLabel('Butler name')).toHaveValue('Alfred')
      await dlg.getByLabel('Butler name').fill('Jeeves')
      await dlg.getByRole('button', { name: 'Rename' }).click()
      await expect(dlg).toHaveCount(0)
      await expect(butlerRow(page).locator('.ws-tab-title')).toHaveText('Jeeves · Butler')
      await expect(notesIsland(page).locator('.wb-title')).toHaveText('Notes · Jeeves')
      await expect
        .poll(() => settingsOnDisk(env).butler)
        .toEqual({ name: 'Jeeves', formerNames: ['Alfred'] })

      await openSettings(page)
      await page.locator('.set-ni', { hasText: 'About' }).click()
      await page.getByRole('button', { name: 'Reset…' }).click()
      await page.locator('.set-confirm').getByRole('button', { name: 'Reset' }).click()
      await expect.poll(() => settingsOnDisk(env).fontSize).toBe(13)
      expect(settingsOnDisk(env).butler).toEqual({ name: 'Jeeves', formerNames: ['Alfred'] })
      await page.keyboard.press('Escape')
      await expect(butlerRow(page).locator('.ws-tab-title')).toHaveText('Jeeves · Butler')
    } finally {
      await close()
    }
  })

  test('while the butler is open the Notes island shows the global note, which its koloft note reads and adds to; its koloft cron needs --workspace, which reaches that workspace’s tasks', async ({
    env
  }) => {
    seedNote(env, GLOBAL_SCOPE, 'from the owner')
    const { page, close } = await launched(env)
    try {
      await openButler(page)
      await expect(notesIsland(page).locator('.wb-title')).toHaveText('Notes · Alfred')
      await expect(notesIsland(page)).toContainText('from the owner')

      expect(await koloftSays(page, 'note')).toContain('from the owner')
      expect(await koloftSays(page, 'note append from the butler')).toContain('Added')
      expect(notesOnDisk(env, GLOBAL_SCOPE)).toBe('from the owner\nfrom the butler\n')
      expect(await koloftSays(page, 'cron list')).toContain(NOT_PINNED)
      expect(await koloftRun(page, 'cron list --workspace ws-a')).toEqual({
        text: expect.stringContaining('This workspace has no scheduled tasks.'),
        exit: 0
      })
    } finally {
      await close()
    }
  })

  test('a Codex butler reads and adds to the same global note', async ({ env }) => {
    installCodex(env)
    seedNote(env, GLOBAL_SCOPE, 'from the owner')
    const { page, close } = await launched(env, { assist: { backend: 'codex' } })
    try {
      await openButler(page)
      expect(await koloftSays(page, 'note')).toContain('from the owner')
      expect(await koloftSays(page, 'note append from Codex')).toContain('Added')
      expect(notesOnDisk(env, GLOBAL_SCOPE)).toBe('from the owner\nfrom Codex\n')
    } finally {
      await close()
    }
  })

  // ADR-0029
  test('a Codex butler gets its role as developer instructions, runs in its own folder with no gate and the owner’s skip-permissions setting — approvals never and the danger-full-access sandbox, like any tab — and its session stays out of the workspace rows', async ({
    env
  }) => {
    installCodex(env)
    const { page, close } = await launched(env, { assist: { backend: 'codex' } })
    try {
      await openButler(page)
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
      const servers = codexServers(env)
      expect(
        servers.some((s) =>
          s.argv.some(
            (a) => a.startsWith('developer_instructions=') && a.includes(BUTLER_ROLE_OPENS)
          )
        )
      ).toBe(true)
      for (const s of servers) {
        expect(s.codexGate).toBeNull()
        const beforeTools = s.argv
          .filter((a) => a.startsWith('hooks.PreToolUse='))
          .flatMap((a) =>
            [...a.matchAll(/command=("(?:[^"\\]|\\.)*")/g)].map((m) =>
              (JSON.parse(m[1]) as string).split(' ').pop()
            )
          )
        const notAGate = ['shell-before', 'question-with-no-box']
        expect(beforeTools.filter((hook) => !notAGate.includes(hook!))).toEqual([])
      }
      const tui = firstCodexCall(env)
      expect(tui.cwd).toBe(butlerFolder(env))
      expect(tui.argv[tui.argv.indexOf('-s') + 1]).toBe('danger-full-access')
      expect(tui.argv[tui.argv.indexOf('-a') + 1]).toBe('never')
      expect(readAllCalls(env)).toEqual([])
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
    } finally {
      await close()
    }
  })

  // CODEX§11
  test('a Codex butler closed, then opened after Skip permission prompts was turned off in Settings ▸ Accounts, starts a new conversation without the flags that skip asks, and a toast says why; closed and opened again with the setting left alone, it resumes that new conversation and says nothing', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodex(env)
    const { app, page, close } = await launched(env, {
      assist: { backend: 'codex' },
      skipPermissions: true
    })
    const closeButlerOnceItsTurnIsOver = async (): Promise<void> => {
      await expect.poll(() => shownTermText(page), { timeout: 60_000 }).toContain('Codex done')
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(butlerRow(page)).toHaveClass(/st-waiting/)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(butlerRow(page)).toHaveClass(/\bcold\b/, { timeout: 30_000 })
    }
    try {
      await openButler(page)
      await closeButlerOnceItsTurnIsOver()
      const [first] = codexCalls(env)
      expect(first.argv).toContain('danger-full-access')

      await openSettings(page)
      await page.locator(EXT.nav, { hasText: 'Accounts' }).click()
      await page
        .locator('.set-row', { hasText: 'Skip permission prompts' })
        .getByRole('switch')
        .uncheck()
      await expect.poll(() => settingsOnDisk(env).skipPermissions).toBe(false)
      await closeSettings(page)

      await butlerRow(page).click()
      await expect(
        page.locator('.toast-msg', {
          hasText: 'would not follow the changed Skip permission prompts setting'
        })
      ).toBeVisible({ timeout: 30_000 })
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(2)
      const second = codexCalls(env)[1]
      expect(second.method).toBe('thread/start')
      expect(second.sessionId).not.toBe(first.sessionId)
      expect(second.argv).not.toContain('danger-full-access')
      await closeButlerOnceItsTurnIsOver()

      await expect(page.locator('.toast')).toHaveCount(0, { timeout: 20_000 })
      await butlerRow(page).click()
      await expectNoToastAtAnyMomentOfAWindow(page)
      await expect.poll(() => codexCalls(env).length, { timeout: 60_000 }).toBe(3)
      expect(codexCalls(env)[2]).toMatchObject({
        method: 'thread/resume',
        sessionId: second.sessionId
      })
    } finally {
      await close()
    }
  })

  // AGY§8
  test('an Antigravity butler opened from the sidebar with nothing to say stays open past the start deadline, and its first message binds it', async ({
    env
  }) => {
    installAgy(env)
    env.launchEnv.KOLOFT_CRON_BIND_DEADLINE_MS = String(SHORT_BIND_DEADLINE_MS)
    const { page, close } = await launched(env, { assist: { backend: 'agy' } })
    try {
      await butlerRow(page).click()
      await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
      await page.waitForTimeout(SHORT_BIND_DEADLINE_MS + DEADLINE_FIRED_SETTLE_MS)
      await expectNoToastAtAnyMomentOfAWindow(page)
      await expect(butlerRow(page)).not.toHaveClass(/\bcold\b/)

      await runIn(page, centerTerm(page), 'hello')
      await expect(butlerRow(page)).toHaveClass(/st-(working|waiting)/, { timeout: 60_000 })
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
    } finally {
      await close()
    }
  })

  // AGY§8
  test('what ⌘P hands on to an Antigravity butler opened from the sidebar long before is typed into it as its first prompt, which binds it, and the helper starts', async ({
    env
  }) => {
    installAgy(env)
    env.launchEnv.KOLOFT_CRON_BIND_DEADLINE_MS = String(SHORT_BIND_DEADLINE_MS)
    const { app, page, close } = await launched(env, AGY_EVERYWHERE)
    try {
      await butlerRow(page).click()
      await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
      const butlerTab = (await butlerRow(page).getAttribute('data-tab-id')) ?? ''
      await page.waitForTimeout(SHORT_BIND_DEADLINE_MS + DEADLINE_FIRED_SETTLE_MS)
      await expectNoToastAtAnyMomentOfAWindow(page)

      await askInPalette(app, page, 'turn on dark mode')
      await expect(butlerHelperRows(page)).toHaveCount(1, { timeout: 60_000 })
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
      expect((await terminalText(page, butlerTab)).replace(/\s+/g, '')).toContain(
        A_HELPER_HAS_IT_SQUEEZED
      )
      await expect(butlerRow(page)).toHaveAttribute('data-tab-id', butlerTab)
    } finally {
      await close()
    }
  })

  // AGY§8
  test('koloft session send from another session to an Antigravity butler opened with nothing to say long before types the message in as its first prompt, which binds it', async ({
    env
  }) => {
    installAgy(env)
    env.launchEnv.KOLOFT_CRON_BIND_DEADLINE_MS = String(SHORT_BIND_DEADLINE_MS)
    const { page, close } = await launched(env, { assist: { backend: 'agy' } })
    try {
      await butlerRow(page).click()
      await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
      const butlerTab = (await butlerRow(page).getAttribute('data-tab-id')) ?? ''
      await page.waitForTimeout(SHORT_BIND_DEADLINE_MS + DEADLINE_FIRED_SETTLE_MS)
      await startSessionIn(page, 'ws-a', { method: 'Claude' })

      const sent = await koloftRun(page, 'session send Alfred "please tidy the notes"')
      expect(sent.exit).toBe(0)
      expect(sent.text).toContain('Typed into Alfred.')
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
      expect((await terminalText(page, butlerTab)).replace(/\s+/g, '')).toContain(
        'pleasetidythenotes'
      )
      await expectNoToastAtAnyMomentOfAWindow(page)
      await expect(butlerRow(page)).toHaveAttribute('data-tab-id', butlerTab)
    } finally {
      await close()
    }
  })

  // AGY§21
  test('an Antigravity butler set to Gemini 4 Carbon, which no account has, does not start; a notice that stays says so under its name, and Pick again opens its row', async ({
    env
  }) => {
    installAgy(env)
    const { page, close } = await launched(env, {
      assist: { butler: { backend: 'agy', model: 'gemini-4-carbon', effort: 'high' } }
    })
    try {
      await butlerRow(page).click()
      const notice = page.locator('.toast.notice')
      await expect(
        notice.locator('.toast-msg', {
          hasText: 'No Antigravity account has Carbon (set in: Alfred)'
        })
      ).toBeVisible({ timeout: 60_000 })
      expect(agySessionCalls(env)).toEqual([])
      await notice.getByRole('button', { name: 'Pick again' }).click()
      await expect(notice).toHaveCount(0)
      await expect(page.getByRole('button', { name: /^Alfred: / })).toHaveAttribute(
        'aria-expanded',
        'true'
      )
    } finally {
      await close()
    }
  })

  test('the butler, and a helper it starts in its own folder naming no model, take what its row on Plugins ▸ Butler sets first and the rest from Settings ▸ Sessions ▸ Default model, as that row says', async ({
    env
  }) => {
    const { page, close } = await launched(env, {
      koloftPicks: { claude: { model: 'sonnet', effort: 'low' } },
      assist: { butler: { backend: 'claude', effort: 'medium' } }
    })
    try {
      const pane = await openPluginPage(page, 'Butler')
      await pane.getByRole('button', { name: /^Alfred: / }).click()
      const hint = pane.locator('.set-row.child .fgrid .field-hint', { hasText: /^Default: / })
      await expect(hint).toContainText('Settings ▸ Sessions ▸ Default model')
      await expect(hint).toContainText('Sonnet · Low')
      await closeSettings(page)

      await openButler(page)
      const { argv } = (await waitForAllCalls(env, 1))[0]
      expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet')
      expect(argv[argv.indexOf('--effort') + 1]).toBe('medium')

      const butlerTab = await butlerTabId(page, env)
      await page.evaluate(
        (id) => window.api.terminal.write(id, '/koloft session new -- look into the logs\r'),
        butlerTab
      )
      const helper = (await waitForAllCalls(env, 2, 60_000))[1]
      expect(helper.cwd).toBe(butlerFolder(env))
      expect(helper.argv[helper.argv.indexOf('--model') + 1]).toBe('sonnet')
      expect(helper.argv[helper.argv.indexOf('--effort') + 1]).toBe('medium')
    } finally {
      await close()
    }
  })

  test('a butler pick an earlier Koloft saved as Assist’s butler row, beside an Assist agent and a small job’s pick, still holds after the upgrade: the butler starts on it and its row reads it', async ({
    env
  }) => {
    const { page, close } = await launched(env, {
      koloftPicks: { claude: { model: 'opus', effort: 'high' } },
      assist: {
        backend: 'claude',
        rows: {
          title: { backend: 'claude', model: 'haiku' },
          butler: { backend: 'claude', model: 'sonnet', effort: 'medium' }
        }
      }
    })
    try {
      const pane = await openPluginPage(page, 'Butler')
      await expect(pane.getByRole('button', { name: /^Alfred: / })).toHaveText(
        'Claude · Sonnet · Medium'
      )
      await closeSettings(page)

      await openButler(page)
      const { argv } = (await waitForAllCalls(env, 1))[0]
      expect(argv[argv.indexOf('--model') + 1]).toBe('sonnet')
      expect(argv[argv.indexOf('--effort') + 1]).toBe('medium')
    } finally {
      await close()
    }
  })

  // AGY§5 AGY§8
  test('an Antigravity butler opened from the sidebar that is stuck on a setup screen is closed at the start deadline as "did not start", with nothing said to it', async ({
    env
  }) => {
    installAgy(env)
    fs.writeFileSync(path.join(env.home, 'fake-agy-stuck-in-setup'), '')
    env.launchEnv.KOLOFT_CRON_BIND_DEADLINE_MS = String(SHORT_BIND_DEADLINE_MS)
    const { page, close } = await launched(env, { assist: { backend: 'agy' } })
    try {
      await butlerRow(page).click()
      await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
      await expect(page.locator('.toast', { hasText: 'Alfred did not start.' })).toBeVisible({
        timeout: SHORT_BIND_DEADLINE_MS * 3
      })
      expect(butlerSessionOnDisk(env)?.sessionIds ?? []).toEqual([])
    } finally {
      await close()
    }
  })

  // CODEX§15
  test('the butler lists the sidebar workspaces, and lists and reads a closed Codex session with its workspace, though the session ran in an account home and the default home never loaded it, and once that home reads no turns, reads them from the default home after loading it there', async ({
    env
  }) => {
    installCodex(env)
    const { app, page, close } = await launched(env)
    try {
      await newSessionInWith(page, 'ws-b', 'Codex')
      await waitStartupTurnOver(page, 'ws-b', FAKE_CODEX_SESSION_TITLE)
      const codexId = firstCodexCall(env).sessionId
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/cold/)

      await openButler(page)
      const workspaces = await koloftSays(page, 'workspace list')
      expect(workspaces).toContain(`ws-a · ${env.workspaces.a} · 0 open`)
      expect(workspaces).toContain(`ws-b · ${env.workspaces.b} · 0 open`)

      const listed = await koloftSays(page, 'session list')
      expect(listed).toContain('· Codex · local · closed · last active')
      expect(listed).toContain(`id: ${codexId} · workspace: ${env.workspaces.b}`)

      const said = await koloftSays(page, `session read ${codexId}`)
      expect(said).toContain('owner: Codex fixture session')
      expect(said).toContain('assistant: Codex fixture answered: Codex fixture session')
      const defaultHomeLoaded = path.join(env.launchEnv.CODEX_HOME!, 'fake-codex-loaded', codexId)
      expect(fs.existsSync(defaultHomeLoaded)).toBe(false)

      const accountHomes = path.join(env.userData, 'codex-homes')
      const accountLoaded = fs
        .readdirSync(accountHomes)
        .map((name) => path.join(accountHomes, name, 'fake-codex-loaded', codexId))
        .filter((marker) => fs.existsSync(marker))
      expect(accountLoaded).toHaveLength(1)
      fs.rmSync(accountLoaded[0])
      const readAgain = await koloftSays(page, `session read ${codexId}`)
      expect(readAgain).toContain('assistant: Codex fixture answered: Codex fixture session')
      expect(fs.existsSync(defaultHomeLoaded)).toBe(true)
    } finally {
      await close()
    }
  })

  test('the butler closes an ended Claude session, an ended Codex session and an ended session on another machine for good', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodex(env)
    installFakeRemote(env)
    seedRemoteWorkspace(env)
    seedJsonl(env, remoteDir(env), {
      root: path.dirname(mirrorProjectDir(env)),
      cwd: remoteDir(env),
      summary: 'Yesterday on the build machine'
    })
    const { app, page, close } = await launched(env)
    try {
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveClass(/\bcold\b/, { timeout: 30_000 })
      await startSessionIn(page, 'ws-a', { method: 'Claude' })
      const claudeId = (await waitForAllCalls(env, 1))[0].sessionId
      await waitStartupTurnOver(page, 'ws-a')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'ws-a')).toHaveClass(/cold/)
      await newSessionInWith(page, 'ws-b', 'Codex')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/st-waiting/, { timeout: 60_000 })
      const codexId = firstCodexCall(env).sessionId
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/cold/)

      await openButler(page)
      const closed = async (ref: string): Promise<void> => {
        const { exit, text } = await koloftRun(page, `session close ${ref}`)
        expect(exit).toBe(0)
        expect(text).toContain('Closed "')
      }
      await closed(claudeId)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
      await closed(codexId)
      await expect(wsRows(page, 'ws-b')).toHaveCount(0)

      await closed("'Yesterday on the build machine'")
      await expect(wsRows(page, REMOTE_WS_NAME)).toHaveCount(0)
    } finally {
      await close()
      killFakeRemote(env)
    }
  })

  test('a close the butler asks for that git cannot finish is refused in its answer and shown to the owner in a toast, and does not reach the butler again as a [Koloft] message; once the folder is gone, closing again is answered as closed', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const fx = setupGitFixture(env)
    fs.appendFileSync(path.join(fx.clone, '.git', 'info', 'exclude'), 'node_modules/\nNOTES.md\n')
    const { page, close } = await launched(env)
    const readOnly = path.join(fx.clone, '.claude', 'worktrees', 'kid', 'node_modules', 'ro')
    try {
      const dlg = await openWorktreeSession(page, 'repo')
      await dlg.getByRole('textbox').click()
      await page.keyboard.type('kid')
      await page.keyboard.press('Enter')
      const row = wsRows(page, 'repo')
      await expect(row).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })
      const kidId = (await waitForAllCalls(env, 1))[0].sessionId
      fs.mkdirSync(readOnly, { recursive: true })
      fs.writeFileSync(path.join(readOnly, 'pkg.js'), 'ignored')
      fs.chmodSync(readOnly, 0o555)
      await openButler(page)
      const shown = await everyDialogAndToastFromNowOn(page)

      const refused = await koloftRun(page, `session close ${kidId}`)
      expect(refused.exit).toBe(1)
      const why = refused.text.replace(/\s/g, '')
      expect(why).toContain('Koloftcouldnotfinishclosing')
      expect(why).toContain('Permissiondenied')
      await expect
        .poll(async () => (await shown()).join('\n'))
        .toContain('Koloft could not finish closing')
      await expect(row).toHaveCount(1, { timeout: 30_000 })

      fs.chmodSync(readOnly, 0o755)
      fs.rmSync(path.join(fx.clone, '.claude', 'worktrees', 'kid'), { recursive: true })
      runGit(fx.clone, 'branch', '-D', 'worktree-kid')
      const closed = await koloftRun(page, `session close ${kidId}`)
      expect(closed.exit).toBe(0)
      expect(closed.text).toContain('Closed "')
      await expect(row).toHaveCount(0, { timeout: 30_000 })
      expect(peerLines(env)).not.toContain('could not finish closing')
    } finally {
      if (fs.existsSync(readOnly)) fs.chmodSync(readOnly, 0o755)
      await close()
    }
  })

  test('the butler’s koloft todo prints how to sort out the to-dos, each workspace and the sessions waiting on the owner; koloft todo note keeps a workspace’s to-do note in Koloft’s settings, under its folder where the signed-in accounts tell which of its remotes is the owner’s; a session in a workspace is refused koloft todo', async ({
    env
  }) => {
    const cloneWithoutOrigin = env.workspaces.b
    gitInit(cloneWithoutOrigin)
    runGit(cloneWithoutOrigin, 'remote', 'add', 'sam', 'https://github.com/sam-work/shop.git')
    runGit(cloneWithoutOrigin, 'remote', 'add', 'upstream', 'https://github.com/acme/shop.git')
    runGit(cloneWithoutOrigin, 'config', 'protocol.allow', 'never')
    installFakeGh(env, {})
    const github = await withFakeGithubFor(env)
    addAccount(env, github, 'sam-work', 'gho_e2e_sam')
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      await openButler(page)
      const todo = await koloftSays(page, 'todo')
      expect(todo).toContain('SORTING OUT THE TO-DOS')
      expect(todo).toContain(`ws-a · ${env.workspaces.a} · `)
      expect(todo).toContain('no to-do note yet')
      expect(todo).toContain(`Open, finished its turn:\n- "`)
      expect(todo).toMatch(
        new RegExp(
          `" · Claude · ${env.workspaces.a} · local · last active .* · closing it deletes no worktree\\n`
        )
      )

      expect(await koloftSays(page, 'todo note ws-a -- "Issues assigned to me."')).toContain(
        'Saved the to-do note'
      )
      await expect
        .poll(() => Object.values((settingsOnDisk(env).todoNotes ?? {}) as Record<string, string>))
        .toEqual(['Issues assigned to me.'])
      expect(await koloftSays(page, 'todo note ws-a')).toContain('Issues assigned to me.')
      expect(await koloftSays(page, 'todo note ws-b -- "Ship the shop."')).toContain(
        'Saved the to-do note'
      )
      await expect
        .poll(() => settingsOnDisk(env).todoNotes)
        .toEqual({
          [env.workspaces.a]: 'Issues assigned to me.',
          [cloneWithoutOrigin]: 'Ship the shop.'
        })

      await switchToRow(page, wsRows(page, 'ws-a'))
      expect(await koloftRun(page, 'todo')).toEqual({
        text: expect.stringContaining('only the butler and the helpers'),
        exit: 1
      })
    } finally {
      await close()
      await github.close()
    }
  })

  test('koloft todo lists a session whose tab went to sleep as open and asleep, never leaving it out as working', async ({
    env
  }) => {
    env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
    env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
    const { page, close } = await launched(env)
    try {
      setNextSessionTitle(env, 'Napping')
      await startSessionIn(page, 'ws-a')
      const [napping] = await waitForCalls(env, 1)
      await openButler(page)
      await expect.poll(() => processAlive(napping.pid), { timeout: 40_000 }).toBe(false)
      expect(await koloftSays(page, 'todo')).toMatch(
        /Open, asleep: .*\n- "Napping" · Claude · .* · closing it deletes no worktree\n/
      )
    } finally {
      await close()
    }
  })

  test('for a workspace on another machine that Koloft could not reach yet, koloft todo note says so and saves nothing; once the machine is back, it knows the repository at the first look, koloft todo lists the instruction files there and koloft todo file reads one over the connection Koloft already has; out of reach again, both say so', async ({
    env
  }) => {
    installFakeRemote(env)
    seedRemoteWorkspace(env)
    installFakeGh(env, {})
    cloneOf('https://github.com/acme/widgets.git', remoteDir(env))
    fs.writeFileSync(path.join(remoteDir(env), 'AGENTS.md'), 'Needs decision (@octo): marks it.')
    breakConnection(env)
    const outOfReach = `could not reach ${REMOTE_HOST}`
    const { page, close } = await launched(env, { gitAutoFetch: false })
    try {
      await openButler(page)
      const unsaved = await koloftRun(
        page,
        `todo note ${REMOTE_WS_NAME} -- "Issues assigned to me."`
      )
      expect(unsaved.exit).toBe(1)
      expect(unsaved.text).toContain(outOfReach)

      healConnection(env)

      expect(await koloftSays(page, `todo note ${REMOTE_WS_NAME}`)).toContain(
        'The repository acme/widgets has no to-do note yet.'
      )
      await expect
        .poll(async () => koloftSays(page, 'todo'), { timeout: 60_000 })
        .toMatch(/proj · .* · GitHub acme\/widgets · .* · no to-do note yet · files: AGENTS\.md/)
      expect(await koloftSays(page, `todo file ${REMOTE_WS_NAME} AGENTS.md`)).toContain(
        'Needs decision (@octo): marks it.'
      )

      breakConnection(env)

      const file = await koloftRun(page, `todo file ${REMOTE_WS_NAME} AGENTS.md`)
      expect(file.exit).toBe(1)
      expect(file.text).toContain(outOfReach)
      expect(file.text).not.toContain('is not one of the files')
      const todo = await koloftRun(page, 'todo')
      expect(todo.exit).toBe(0)
      expect(todo.text).toMatch(new RegExp(`proj · .*${outOfReach}`))
    } finally {
      await close()
      killFakeRemote(env)
    }
  })

  test('a session the butler starts in a workspace says so in its row: a small Assist mark, "started by Alfred", that a session the owner started does not have', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      await openButler(page)
      expect(await koloftSays(page, 'session new --workspace ws-b -- "Check the docs."')).toContain(
        'Started'
      )
      await expect(wsRows(page, 'ws-b')).toHaveCount(1, { timeout: 30_000 })
      const mark = '.ws-tab-sub .session-backend-icon[title="started by Alfred"]'
      await expect(wsRows(page, 'ws-b').locator(mark)).toHaveCount(1, { timeout: 30_000 })
      await expect(wsRows(page, 'ws-a').locator(mark)).toHaveCount(0)
    } finally {
      await close()
    }
  })

  test('the butler gets the result a session it started in a workspace sends it with SendMessage once, and is not handed the reply of that turn after it, nor does that session’s row mark the turn for the owner', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await openButler(page)
      const socket = messagingSocketIn(env.home, butlerCalls(env)[0].sessionId)
      expect(socket).toBeTruthy()
      const result = 'the docs are fine, sent once'
      const theTurnsReplyOpens = 'Sent to uds:'
      fs.writeFileSync(
        path.join(env.home, A_HELPERS_FIRST_TURN_RUNS_IN_PLACE_OF_ITS_TASK),
        `/later /send-message uds:${socket} ${result}`
      )
      expect(
        await koloftSays(page, 'session new --backend claude --workspace ws-b -- "Check the docs."')
      ).toContain('Started')
      const started = wsRows(page, 'ws-b')
      await expect(started).toHaveCount(1, { timeout: 30_000 })
      const itsTab = (await started.getAttribute('data-tab-id'))!
      const itShows = (): Promise<string> => terminalText(page, itsTab)
      await expect.poll(itShows, { timeout: 60_000 }).toContain('armed /send-message')

      fs.writeFileSync(path.join(env.home, A_HELPERS_HELD_LINE_RUNS_ONCE_THIS_EXISTS), '')
      await expect.poll(itShows, { timeout: 60_000 }).toContain('sent to uds:')
      const whatTheButlerGot = (): string[] =>
        peerLines(env)
          .split('\n')
          .filter((line) => line.includes(result) || line.includes(theTurnsReplyOpens))
      await page.waitForTimeout(A_SECOND_HAND_OVER_WOULD_ARRIVE_WITHIN_MS)
      expect(whatTheButlerGot()).toEqual([expect.stringContaining(result)])
      await expect(started.locator('.ws-tab-unread')).toHaveCount(0)
    } finally {
      await close()
    }
  })
})

test.describe('Ordinary sessions: every koloft command, on any session in any workspace', () => {
  test('a plain session lists the workspaces, sees and stops a session in another workspace, messages it once closed so it is resumed, and starts a session of another kind in another workspace — all once refused to anything but Assist', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installCodex(env)
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-b', { method: 'Claude' })
      const elsewhere = (await waitForAllCalls(env, 1))[0].sessionId
      await startSessionIn(page, 'ws-a', { method: 'Claude' })

      const workspaces = await koloftRun(page, 'workspace list')
      expect(workspaces.exit).toBe(0)
      expect(workspaces.text).toContain(`ws-b · ${env.workspaces.b}`)

      const screen = await koloftRun(page, `session screen ${elsewhere}`)
      expect(screen.exit).toBe(0)
      expect(screen.text).toContain('The screen of')

      const stop = await koloftRun(page, `session stop ${elsewhere}`)
      expect(stop.exit).toBe(0)
      expect(stop.text).toContain('Closed')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/cold/)

      expect((await koloftRun(page, `session send ${elsewhere} "carry on please"`)).exit).toBe(0)
      await expect(wsRows(page, 'ws-b')).not.toHaveClass(/cold/, { timeout: 60_000 })
      await expect.poll(() => peerLines(env), { timeout: 60_000 }).toContain('carry on please')

      const started = await koloftRun(
        page,
        'session new --workspace ws-b --backend codex -- "Check the docs."'
      )
      expect(started.exit).toBe(0)
      await expect
        .poll(() => fs.existsSync(path.join(env.home, 'fake-codex-calls.jsonl')), {
          timeout: 60_000
        })
        .toBe(true)
      expect(firstCodexCall(env).cwd).toBe(env.workspaces.b)
    } finally {
      await close()
    }
  })

  test('a butler with no Discord channel hears from Koloft, once for each message, that one it sent with koloft session send to a closed session that cannot be started again could not be delivered', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      const [target] = await waitForAllCalls(env, 1)
      await openButler(page)
      expect((await koloftRun(page, `session stop ${target.sessionId}`)).exit).toBe(0)
      await expect.poll(() => processAlive(target.pid), { timeout: 30_000 }).toBe(false)
      fs.writeFileSync(env.claudeExitFile, '1')

      const itReads = transcriptFile(env.home, butlerFolder(env), butlerCalls(env)[0].sessionId)
      const notices = (): string[] =>
        koloftMessagesIn(itReads).read.filter((said) =>
          /^\[Koloft\] Could not deliver to .+: \S/.test(said)
        )
      for (const nth of [1, 2]) {
        expect((await koloftRun(page, `session send ${target.sessionId} go on`)).exit).toBe(0)
        await expect.poll(() => notices().length, { timeout: 60_000 }).toBe(nth)
        await expect(butlerRow(page)).toHaveClass(/st-waiting/, { timeout: 60_000 })
      }
      expect(notices()).toHaveLength(2)
    } finally {
      await close()
    }
  })

  test('a plain session with no Discord runs a slash command in another session and is handed what it printed, as a message from Koloft', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-b')
      const target = (await waitForAllCalls(env, 1))[0].sessionId
      await startSessionIn(page, 'ws-a')
      const ran = await koloftRun(page, `session command ${target} /context`)
      expect(ran.exit).toBe(0)
      expect(ran.text).toContain('hand you what it prints')
      await expect
        .poll(() => peerLines(env), { timeout: 60_000 })
        .toMatch(/\(From Koloft:\) ⌨️ \*\*[^*]+\*\* ran \/context:/)
    } finally {
      await close()
    }
  })

  test('closing an ordinary session’s tab selects its workspace row and leaves a closed butler closed; closing the butler’s own tab while a session is open does not open it again', async ({
    env
  }) => {
    test.setTimeout(240_000)
    const { app, page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      await waitStartupTurnOver(page, 'ws-a')
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(wsRows(page, 'ws-a')).toHaveClass(/cold/)
      await landsOnTheWorkspaceRow(page, 'ws-a')
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      expect(butlerCalls(env)).toHaveLength(0)

      await startSessionIn(page, 'ws-b')
      await butlerRow(page).click()
      await expect(butlerRow(page)).toHaveClass(/\bactive\b/, { timeout: 60_000 })
      await expect.poll(() => butlerCalls(env).length).toBe(1)
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)
      expect(butlerCalls(env)).toHaveLength(1)
    } finally {
      await close()
    }
  })

  test('a watched session that ends by itself selects its workspace row too; one that ends while the owner watches another leaves the screen where it is', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await startSessionIn(page, 'ws-a')
      await runIn(page, centerTerm(page), '/exit')
      await expect(wsRows(page, 'ws-a')).toHaveCount(0, { timeout: 30_000 })
      await landsOnTheWorkspaceRow(page, 'ws-a')
      expect(butlerCalls(env)).toHaveLength(0)

      const before = readAllCalls(env).length
      await startSessionIn(page, 'ws-a')
      const unwatched = (await waitForAllCalls(env, before + 1))
        .slice(before)
        .find((c) => c.cwd === env.workspaces.a)
      if (!unwatched) throw new Error('the ws-a session did not start')
      await startSessionIn(page, 'ws-b')
      expect((await koloftRun(page, `session stop ${unwatched.sessionId}`)).exit).toBe(0)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/cold/)
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(wsRows(page, 'ws-b')).toHaveClass(/\bactive\b/)
      await expect(butlerRow(page)).not.toHaveClass(/\bactive\b/)
    } finally {
      await close()
    }
  })
})

test.describe('The butler row while Discord is switched in Settings ▸ Plugins', () => {
  async function switchDiscord(page: Page, on: boolean): Promise<void> {
    await openSettings(page)
    await page.locator('.set-ni', { hasText: 'Plugins' }).click()
    await page.getByRole('switch', { name: 'Discord', exact: true }).setChecked(on)
    await closeSettings(page)
  }

  test('turning Discord off while the butler row shows takes its channel line and its Discord menu entries away, and turning it on brings them back, the row working all along', async ({
    env
  }) => {
    const { page, close } = await launched(env, {
      discord: { channel: { guildId: '111', channelId: '222', name: CHANNEL_A } }
    })
    try {
      const where = butlerRow(page).locator('.ws-tab-sub')
      await expect(where).toHaveText(`#${CHANNEL_A}`)
      const plainMenu = ['Open↩', 'Rename…', 'Start a fresh conversation']
      await switchDiscord(page, false)
      await expect(where).toHaveText('')
      expect(await butlerMenu(page)).toEqual(plainMenu)
      await expect(page.locator('.menu .sep')).toHaveCount(0)
      await closeMenu(page)
      await switchDiscord(page, true)
      await expect(where).toHaveText(`#${CHANNEL_A}`)
      expect(await butlerMenu(page)).toEqual([
        ...plainMenu,
        'Change Discord channel…',
        'Unbind Discord'
      ])
    } finally {
      await close()
    }
  })
})

test.describe('The butler without Discord: talked to from the sidebar, the butler however its session is started', () => {
  // ADR-0029
  test('with no Discord at all the butler row says it is not on Discord, and resuming its session the ordinary way is still the butler, ungated, and kept out of the workspace rows', async ({
    env
  }) => {
    const { page, close } = await launched(env)
    try {
      await openButler(page)
      const first = (await waitForAllCalls(env, 1))[0]
      expect(first.cwd).toBe(butlerFolder(env))
      const write = {
        tool_name: 'Write',
        tool_input: { file_path: path.join(env.workspaces.a, 'x') }
      }
      expect(gateSays(first, write)).toBe('no gate')
      await expect.poll(() => butlerSessionOnDisk(env)?.sessionIds.length).toBe(1)
      await expect(butlerRow(page).locator('.ws-tab-sub')).toHaveText(NOT_ON_DISCORD)

      const key = butlerSessionOnDisk(env)!.lastSessionKey!
      const tabId = await butlerTabId(page, env)
      await page.evaluate((id) => window.api.terminal.kill(id), tabId)
      await expect
        .poll(async () =>
          (await page.evaluate(() => window.api.sessions.list())).some((s) => s.tabId === tabId)
        )
        .toBe(false)
      await page.evaluate((req) => window.api.sessions.resume(req), {
        sessionId: key,
        cwd: first.cwd
      })
      const resumed = (await waitForAllCalls(env, 2))[1]
      expect(resumedId(resumed)).toBe(key)
      expect(gateSays(resumed, write)).toBe('no gate')
      expect(butlerSettingsOf(resumed).crossSessionInbound).toBe('accept')
      await page.waitForTimeout(ROWS_RESCAN_AND_PUSH_SETTLE_MS)
      await expect(wsRows(page, 'ws-a')).toHaveCount(0)
    } finally {
      await close()
    }
  })

  test('when no agent can run, the butler row says why under it in the line its click toast says, hovering gives every agent’s reason, its link opens Settings ▸ Accounts without starting it, and the line goes once an account can be used', async ({
    env
  }) => {
    const { page, close } = await launched(env, {
      assist: { backend: 'claude' },
      sessionMethods: {
        defaultBackend: 'claude',
        enabled: { claude: true, codex: true, agy: true }
      }
    })
    const toggleClaudeAccount = (on: boolean): Promise<unknown> =>
      page.evaluate(([name, on]) => window.api.accounts.toggle(name, 'apikey', on), [
        E2E_CLAUDE_ACCOUNT,
        on
      ] as const)
    try {
      const why = butlerRow(page).locator('.field-hint.bad')
      await toggleClaudeAccount(false)
      await expect(why).toContainText('Claude')
      const line = (await why.textContent()) ?? ''
      const inFull = (await why.getAttribute('title')) ?? ''
      expect(inFull).toContain(line)
      for (const other of ['Codex', 'Antigravity']) expect(inFull).toContain(other)

      await butlerRow(page).locator('.ws-tab-main').click()
      await expect(page.locator('.toast-msg')).toContainText(line)

      await why.getByRole('button', { name: 'Settings ▸ Accounts' }).click()
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await expect(settings.getByRole('tab', { selected: true })).toHaveText('Accounts')
      expect(readAllCalls(env)).toEqual([])

      await toggleClaudeAccount(true)
      await expect(why).toHaveCount(0)
    } finally {
      await close()
    }
  })

  test('before Koloft has an account, the butler row is grey and opens the Assist setup only when clicked', async ({
    env
  }) => {
    const { page, close } = await launched(env, { accounts: [] })
    try {
      const setup = page.getByRole('dialog', { name: 'Koloft Assist' })
      await expect(butlerRow(page)).toHaveClass(/\bcold\b/)
      await expect(butlerRow(page).locator('.ws-tab-title')).toHaveText('Alfred · Butler')
      await expect(butlerRow(page).locator('.ws-tab-sub')).toHaveText('Not set up — click to start')
      await expect(setup).toHaveCount(0)
      await butlerRow(page).click()
      await expect(setup).toBeVisible()
      expect(readAllCalls(env)).toEqual([])
    } finally {
      await close()
    }
  })
})
