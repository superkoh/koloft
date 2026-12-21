import fs from 'fs'
import path from 'path'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import type { ElectronApplication, Page } from '@playwright/test'
import {
  E2E_AGY_ACCOUNT,
  E2E_CODEX_ACCOUNT,
  addAgyAccount,
  addCodexAccount,
  installCodex,
  seededAccount,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { BACKEND_LABEL } from '../../src/shared/sessionBackend'
import { codexCalls, startLocalSession } from './helpers/codex'
import {
  centerTerm,
  clickAppMenuItem,
  closeKeptTab,
  ENDED_ROW_NOTE,
  focusOwner,
  gitInit,
  killSession,
  layoutOnDisk,
  openMenu,
  openSessionTerminal,
  openWorktreeSession,
  panelShellPid,
  panelTerm,
  processAlive,
  readCalls,
  runIn,
  seedGlobalTerm,
  seedJsonl,
  sendShortcut,
  startSessionIn,
  switchToRow,
  terminalText,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'
import {
  WORKBENCH,
  artifactBody,
  openFileTab,
  persistedTabsOnDisk,
  waitPanelAttached,
  wbActiveTab,
  wbTabTitles,
  wbTabs,
  workbenchPanel
} from './helpers/workbench'
import {
  REMOTE_WS_NAME,
  addRemoteWorkspace,
  installFakeRemote,
  killFakeRemote,
  machineHome
} from './helpers/remote'

const FILES_LABEL = 'Files'
const RC_FILES_RUN_LONGER_THAN_THE_TAB_TAKES_TO_SHOW_S = 3

const SHELL_TITLE = 'zsh'

function termBodies(page: Page): ReturnType<Page['locator']> {
  return page.locator(`${WORKBENCH.panel} .wb-term`)
}

function focusInShell(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null
    return !!el && el.tagName === 'TEXTAREA' && el.closest('.wb-term') !== null
  })
}

async function newTabKey(page: Page): Promise<void> {
  await page.keyboard.press('Meta+t')
}

async function closeTabKey(app: ElectronApplication): Promise<void> {
  await sendShortcut(app, 'shortcut:close-tab')
}

// PLATFORM§2
function withShimsAheadOfSystemOpen(env: E2EEnv, cmd: string): string {
  return `export PATH="${env.shimDir}:${env.fakeBin}:$PATH"; hash -r; ${cmd}`
}

const leaveTimeToSwitchSessionBeforeOpenLands = 'sleep 3; '
const ESC_KEY_CODE = 27
const WAITING_TO_IDLE_MS = 1000
const IDLE_TO_SLEEP_MS = 3000

async function sessionWithShell(app: ElectronApplication, page: Page, ws: string): Promise<void> {
  await startSessionIn(page, ws)
  await openSessionTerminal(app, page)
}

test.describe('Workbench terminal tabs: a shell is a tab owned by a conversation tab — it needs a live session, dies with it, never survives a restart, and rides through /clear, /resume and ⇧⌘R', () => {
  test.describe('opening a terminal tab', () => {
    test('T-WT-01: ⌃` opens a terminal tab in the session’s own directory, focused; ⌘T opens a second', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(240_000)
      await startSessionIn(page, 'ws-a')

      await clickAppMenuItem(app, page, 'toggle-browser')
      await expect(workbenchPanel(page)).toBeHidden()

      await openSessionTerminal(app, page)

      await expect(workbenchPanel(page)).toBeVisible()
      await expect(termBodies(page)).toHaveCount(1)
      await expect(page.locator(`${WORKBENCH.panel}[data-kind="terminal"]`)).toHaveCount(1)
      expect(await wbTabTitles(page)).toEqual([FILES_LABEL, SHELL_TITLE])
      await expect(wbActiveTab(page)).toHaveText(SHELL_TITLE)
      expect(await focusInShell(page)).toBe(true)

      await runIn(page, panelTerm(page), `[ "$PWD" = '${env.workspaces.a}' ] && echo WT01_CWD_OK`)
      await expect(panelTerm(page)).toContainText('WT01_CWD_OK', { timeout: 25_000 })
      await expect(page.locator(WORKBENCH.artifactTitle)).toContainText(
        path.basename(env.workspaces.a)
      )

      await panelTerm(page).click()
      await newTabKey(page)
      await expect(termBodies(page)).toHaveCount(2, { timeout: 40_000 })
      expect(await wbTabTitles(page)).toEqual([FILES_LABEL, SHELL_TITLE, SHELL_TITLE])
    })

    test('T-WT-02: a worktree session’s terminal starts in the worktree, not the repo root', async ({
      env
    }) => {
      test.setTimeout(240_000)
      gitInit(env.workspaces.a)

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await waitBooted(page)

        const dlg = await openWorktreeSession(page, 'ws-a')
        await dlg.getByRole('textbox').click()
        await page.keyboard.type('wt197')
        await page.keyboard.press('Enter')
        await expect(dlg).toHaveCount(0)
        const [call] = await waitForCalls(env, 1)
        const wtDir = fs.realpathSync(path.join(env.workspaces.a, '.claude', 'worktrees', 'wt197'))
        expect(call.effectiveCwd).toBe(wtDir)
        expect(call.cwd).toBe(env.workspaces.a)
        await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(0, { timeout: 60_000 })

        await openSessionTerminal(app, page)

        await runIn(page, panelTerm(page), `[ "$PWD" = '${wtDir}' ] && echo WT02_CWD_OK`)
        await expect(panelTerm(page)).toContainText('WT02_CWD_OK', { timeout: 25_000 })
      } finally {
        await app.close().catch(() => {})
      }
    })

    for (const remote of [false, true]) {
      test(`a line typed into a new ${remote ? 'remote ' : ''}terminal tab while its shell is still starting waits for Koloft's own line, so it runs ${remote ? 'on the machine' : "with Koloft's shim dir first on PATH"}`, async ({
        env
      }) => {
        test.setTimeout(240_000)
        if (remote) installFakeRemote(env)
        fs.appendFileSync(
          path.join(env.home, '.zshrc'),
          `\nsleep ${RC_FILES_RUN_LONGER_THAN_THE_TAB_TAKES_TO_SHOW_S}\n`
        )
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          if (remote) await addRemoteWorkspace(page, env)
          await startSessionIn(page, remote ? REMOTE_WS_NAME : 'ws-a', { remote })
          const before = await termBodies(page).count()
          await sendShortcut(app, 'shortcut:new-terminal-tab')
          const shell = termBodies(page).nth(before)
          await expect(shell).toHaveAttribute('data-pty', /.+/, { timeout: 40_000 })
          const ptyId = (await shell.getAttribute('data-pty'))!
          const check = remote
            ? `[ "$HOME" = '${machineHome(env)}' ]`
            : `[ "\${PATH%%:*}" = '${env.shimDir}' ]`
          await page.evaluate(
            ([id, line]) => window.api.terminal.write(id, line),
            [ptyId, `${check} && echo EARLY_$((6 * 7))\r`]
          )

          await expect(panelTerm(page)).toContainText('EARLY_42', { timeout: 60_000 })
        } finally {
          await quitAndClose(app)
          if (remote) killFakeRemote(env)
        }
      })
    }
  })

  test.describe('closing a terminal tab', () => {
    test('T-WT-03: ⌘W in a shell kills only that shell and lands on the neighbour, then Files — and of two ⌘Ws with no click between, the second rides only the product’s own focus hand-back to the panel', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      await startSessionIn(page, 'ws-a')
      const [session] = await waitForCalls(env, 1)
      const row = wsRows(page, 'ws-a').first()

      await runIn(page, centerTerm(page), '/open http://127.0.0.1:1/neighbour')
      await expect(wbTabs(page)).toHaveCount(2, { timeout: 30_000 })
      await openSessionTerminal(app, page)
      const pid = await panelShellPid(page, 'WT03')
      expect(processAlive(pid)).toBe(true)

      await panelTerm(page).click()
      await closeTabKey(app)

      await expect.poll(() => processAlive(pid), { timeout: 30_000 }).toBe(false)
      await expect(termBodies(page)).toHaveCount(0, { timeout: 20_000 })
      await page.waitForTimeout(1500)
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(processAlive(session.pid)).toBe(true)
      await expect(row).not.toHaveClass(/\bcold\b/)
      await expect(centerTerm(page)).toBeVisible()
      await expect(wbActiveTab(page)).toHaveText(/neighbour/)

      await openSessionTerminal(app, page)
      await page
        .locator(`${WORKBENCH.panel} .wb-tab`, { hasText: /neighbour/ })
        .locator(WORKBENCH.tabCloseIn)
        .click()
      await expect(wbTabs(page)).toHaveCount(2, { timeout: 20_000 })
      await panelTerm(page).click()
      await closeTabKey(app)
      await expect(wbTabs(page)).toHaveCount(1, { timeout: 20_000 })
      await expect(wbActiveTab(page)).toHaveClass(/pinned/)

      await openSessionTerminal(app, page)
      await openSessionTerminal(app, page)
      await expect(termBodies(page)).toHaveCount(2, { timeout: 20_000 })
      await panelTerm(page).click()

      await closeTabKey(app)
      await expect(termBodies(page)).toHaveCount(1, { timeout: 20_000 })
      expect(await focusOwner(page)).toBe('panel')

      await closeTabKey(app)
      await expect(termBodies(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(page.locator('.modal')).toHaveCount(0)
      expect(processAlive(session.pid)).toBe(true)
      await expect(row).not.toHaveClass(/\bcold\b/)
    })

    test('T-WT-04: `exit` in a shell removes its terminal tab and leaves the session alone', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(240_000)
      await sessionWithShell(app, page, 'ws-a')
      const [session] = await waitForCalls(env, 1)
      await expect(termBodies(page)).toHaveCount(1)

      await runIn(page, panelTerm(page), 'exit')

      await expect(termBodies(page)).toHaveCount(0, { timeout: 30_000 })
      expect(await wbTabTitles(page)).toEqual([FILES_LABEL])
      expect(processAlive(session.pid)).toBe(true)
      await expect(centerTerm(page)).toBeVisible()
    })

    test('T-WT-04b: `exit` promotes a restored file tab with its body and the caret, not just its title', async ({
      env
    }) => {
      test.setTimeout(420_000)
      const doc = path.join(env.workspaces.a, 'wt04b.md')
      fs.writeFileSync(doc, '# WT04B\n\nbody of the restored tab\n')

      const app1 = await launchApp(env)
      try {
        const page1 = await app1.firstWindow()
        await page1.waitForLoadState('domcontentloaded')
        await expect(page1.locator('.ws-head')).toHaveCount(2, { timeout: 20_000 })
        await startSessionIn(page1, 'ws-a')
        const [call] = await waitForCalls(env, 1)
        await openFileTab(page1, env, doc)
        await expect
          .poll(() => persistedTabsOnDisk(env, call.sessionId).length, { timeout: 30_000 })
          .toBe(1)
      } finally {
        await app1.close().catch(() => {})
      }

      const app2 = await launchApp(env)
      try {
        const page2 = await app2.firstWindow()
        await page2.waitForLoadState('domcontentloaded')
        const row = wsRows(page2, 'ws-a').first()
        await expect(row).toHaveClass(/\bst-(working|waiting|idle)\b/, { timeout: 60_000 })
        await row.click()
        await waitPanelAttached(page2)
        await expect(wbTabs(page2)).toHaveCount(2, { timeout: 30_000 })
        await expect(wbActiveTab(page2)).toHaveClass(/pinned/)
        await expect(artifactBody(page2)).toHaveCount(0)

        await openSessionTerminal(app2, page2)
        await panelTerm(page2).click()
        await runIn(page2, panelTerm(page2), 'exit')
        await expect(termBodies(page2)).toHaveCount(0, { timeout: 30_000 })

        await expect(wbActiveTab(page2)).toHaveText(/wt04b/i, { timeout: 20_000 })
        await expect(artifactBody(page2)).toHaveCount(1, { timeout: 20_000 })
        expect(await focusOwner(page2)).toBe('panel')
        await sendShortcut(app2, 'shortcut:close-tab')
        await expect(wbTabs(page2)).toHaveCount(1, { timeout: 20_000 })
        await expect(page2.locator('.modal')).toHaveCount(0)
        await expect(row).not.toHaveClass(/\bcold\b/)
      } finally {
        await app2.close().catch(() => {})
      }
    })
  })

  test.describe('what a shell is, and is not: never an agent surface, and Esc is its own', () => {
    test('T-WT-05: an interactive claude in a terminal tab is refused, and `-p` still runs', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(240_000)
      await sessionWithShell(app, page, 'ws-a')
      await waitForCalls(env, 1)

      await runIn(page, panelTerm(page), 'claude')
      await expect(panelTerm(page)).toContainText('Koloft terminal', { timeout: 25_000 })
      await expect(panelTerm(page)).toContainText('not an agent surface')
      expect(readCalls(env)).toHaveLength(1)

      await runIn(page, panelTerm(page), 'echo WT05_$((6 * 7))')
      await expect(panelTerm(page)).toContainText('WT05_42', { timeout: 20_000 })
      await runIn(page, panelTerm(page), 'claude -p "x"')
      const calls = await waitForCalls(env, 2)
      expect(calls[1].argv).toContain('-p')
    })

    // ADR-0030
    test('T-WT-05b: codex exec and agy -p in a terminal tab run on the account Koloft picks from Settings ▸ Accounts, not on the Mac’s own login', async ({
      env
    }) => {
      test.setTimeout(240_000)
      addCodexAccount(env, '{}')
      addAgyAccount(env)
      fs.writeFileSync(
        path.join(env.userData, 'agy-homes', E2E_AGY_ACCOUNT, 'antigravity-cli', 'settings.json'),
        JSON.stringify({ modelProvider: 'gemini' })
      )
      const recorders = path.join(env.home, 'recorders')
      fs.mkdirSync(recorders)
      const recorder = (name: string, check: string): void =>
        fs.writeFileSync(
          path.join(recorders, name),
          `#!/bin/sh\nif ${check}; then echo WT05B_${name}_OK; else echo WT05B_${name}_BAD; fi\n`,
          { mode: 0o755 }
        )
      recorder(
        'codex',
        `[ "$CODEX_HOME" = '${path.join(env.userData, 'codex-homes', E2E_CODEX_ACCOUNT)}' ]`
      )
      recorder(
        'agy',
        `[ "$1" = '--gemini_dir=${path.join(env.userData, 'agy-homes', E2E_AGY_ACCOUNT)}' ] && [ "$WSL_INTEROP" = koloft ] && [ "$GEMINI_API_KEY" = fake-gemini-key ]`
      )
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await sessionWithShell(app, page, 'ws-a')
        await runIn(
          page,
          panelTerm(page),
          `export PATH="${env.shimDir}:${recorders}:$PATH"; hash -r; codex exec hi; agy -p hi`
        )
        for (const name of ['codex', 'agy'])
          await expect(panelTerm(page)).toContainText(`WT05B_${name}_OK`, { timeout: 25_000 })
        await expect(panelTerm(page)).not.toContainText('_BAD')
      } finally {
        await quitAndClose(app)
      }
    })

    test('T-WT-05c: with every account of that agent at its limit, codex exec and agy -p in a terminal tab each say so on a line of their own, then still run', async ({
      env
    }) => {
      test.setTimeout(240_000)
      installCodex(env, JSON.stringify({ usedPercent: 100 }))
      const agy = path.join(env.fakeBin, 'agy')
      fs.symlinkSync(path.join(__dirname, 'fixtures', 'fake-agy.js'), agy)
      env.launchEnv.KOLOFT_AGY_CMD = agy
      const agyApp = path.join(env.userData, 'agy-homes', E2E_AGY_ACCOUNT, 'antigravity-cli')
      fs.mkdirSync(path.join(agyApp, 'cache'), { recursive: true })
      fs.writeFileSync(
        path.join(agyApp, 'cache', 'onboarding.json'),
        JSON.stringify({ onboardingComplete: true })
      )
      fs.writeFileSync(path.join(agyApp, 'antigravity-oauth-token'), 'fake')
      const accounts = (
        JSON.parse(fs.readFileSync(path.join(env.userData, 'settings.json'), 'utf8')) as {
          accounts: unknown[]
        }
      ).accounts
      seedSettings(env, {
        hintsOff: true,
        accounts: [...accounts, seededAccount(E2E_AGY_ACCOUNT, 'agy-home')]
      })
      const resetsTomorrow = new Date(Date.now() + 24 * 3600 * 1000).toISOString()
      fs.writeFileSync(
        path.join(env.home, 'fake-agy-usage.json'),
        JSON.stringify({
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                {
                  id: 'gemini-5h',
                  name: 'Five Hour Limit Remaining',
                  window: '5h',
                  remaining_fraction: 0,
                  reset_time: resetsTomorrow
                }
              ]
            }
          ]
        })
      )
      const recorders = path.join(env.home, 'recorders')
      fs.mkdirSync(recorders)
      for (const name of ['codex', 'agy'])
        fs.writeFileSync(path.join(recorders, name), `#!/bin/sh\necho WT05C_${name}_RAN\n`, {
          mode: 0o755
        })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await page.evaluate(() => window.api.accounts.probe())
        await startSessionIn(page, 'ws-a', { method: 'Claude' })
        await openSessionTerminal(app, page)
        await runIn(
          page,
          panelTerm(page),
          `export PATH="${env.shimDir}:${recorders}:$PATH"; hash -r; codex exec hi; agy -p hi`
        )
        for (const name of ['codex', 'agy'] as const) {
          await expect(panelTerm(page)).toContainText(`WT05C_${name}_RAN`, { timeout: 25_000 })
          await expect(panelTerm(page)).toContainText(
            `Every ${BACKEND_LABEL[name]} account is at its limit`
          )
        }
      } finally {
        await quitAndClose(app)
      }
    })

    test('T-WT-06: Esc pressed in a shell reaches the shell, not the panel’s Esc ladder', async ({
      app,
      page
    }) => {
      test.setTimeout(240_000)
      await sessionWithShell(app, page, 'ws-a')

      await runIn(page, panelTerm(page), `echo WT06_READY; read -sk1 k; printf 'GOT_%d\\n' "'$k"`)
      await expect(panelTerm(page)).toContainText('WT06_READY', { timeout: 25_000 })
      await panelTerm(page).click()
      await page.keyboard.press('Escape')

      await expect(panelTerm(page)).toContainText(`GOT_${ESC_KEY_CODE}`, { timeout: 25_000 })
      await expect(workbenchPanel(page)).toBeVisible()
      await expect(termBodies(page)).toHaveCount(1)
    })

    test('T-WT-06b: ⌘←, ⌘→ and ⌘⌫ reach a terminal as Ctrl-A, Ctrl-E and Ctrl-U — line start, line end, delete the line — while a plain ⌫ stays DEL', async ({
      app,
      page
    }) => {
      test.setTimeout(240_000)
      await sessionWithShell(app, page, 'ws-a')

      await runIn(
        page,
        panelTerm(page),
        `echo WT06B_READY; read -sk4 k; printf 'GOT_%d_%d_%d_%d\\n' "'$k[1]" "'$k[2]" "'$k[3]" "'$k[4]"`
      )
      await expect(panelTerm(page)).toContainText('WT06B_READY', { timeout: 25_000 })
      await panelTerm(page).click()
      await page.keyboard.press('Meta+ArrowLeft')
      await page.keyboard.press('Meta+ArrowRight')
      await page.keyboard.press('Meta+Backspace')
      await page.keyboard.press('Backspace')

      await expect(panelTerm(page)).toContainText('GOT_1_5_21_127', { timeout: 25_000 })
    })
  })

  test.describe('the New Terminal Tab gate: one gate for ⌃`, the menu item and the strip’s ＋', () => {
    test('T-WT-07: New Terminal Tab is greyed with no session, while pending and when cold, live in between', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      const itemEnabled = (): Promise<boolean | undefined> =>
        app.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('new-terminal-tab')?.enabled
        )

      await expect(page.locator('.w-empty')).toBeVisible({ timeout: 20_000 })
      await expect.poll(itemEnabled).toBe(false)

      fs.writeFileSync(env.claudeDelayFile, '4000')
      await openMenu(page, page.locator('.ws-head', { hasText: 'ws-a' }))
      await page.locator('.menu .mi', { hasText: 'New session' }).click()
      await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(1, { timeout: 30_000 })
      expect(await itemEnabled()).toBe(false)

      fs.rmSync(env.claudeDelayFile, { force: true })
      await expect(page.locator('.ws .ws-tab.st-pending')).toHaveCount(0, { timeout: 60_000 })
      const [session] = await waitForCalls(env, 1)
      await expect.poll(itemEnabled, { timeout: 30_000 }).toBe(true)
      await clickAppMenuItem(app, page, 'new-terminal-tab')
      await expect(termBodies(page)).toHaveCount(1, { timeout: 40_000 })
      await expect(panelTerm(page)).toBeVisible({ timeout: 40_000 })

      killSession(session.pid, env)
      await expect(wsRows(page, 'ws-a').first()).toHaveClass(/\bcold\b/, { timeout: 40_000 })
      await expect.poll(itemEnabled, { timeout: 20_000 }).toBe(false)
    })
  })

  test.describe('each shell belongs to its own conversation tab', () => {
    test('T-WT-08: a shell keeps its output across a switch to another session and back', async ({
      app,
      page
    }) => {
      test.setTimeout(300_000)
      await sessionWithShell(app, page, 'ws-a')
      await runIn(page, panelTerm(page), 'echo WT08_KEEPS_5511')
      await expect(panelTerm(page)).toContainText('WT08_KEEPS_5511', { timeout: 25_000 })
      const pid = await panelShellPid(page, 'WT08PID')

      await startSessionIn(page, 'ws-b')
      await expect(panelTerm(page)).toHaveCount(0, { timeout: 20_000 })
      expect(processAlive(pid)).toBe(true)

      await wsRows(page, 'ws-a').first().click()

      await expect(panelTerm(page)).toHaveCount(1, { timeout: 20_000 })
      await expect(panelTerm(page)).toContainText('WT08_KEEPS_5511', { timeout: 25_000 })
      await expect.poll(() => focusOwner(page)).toBe('tui')
      await runIn(page, panelTerm(page), 'echo WT08_STILL_$$')
      await expect(panelTerm(page)).toContainText(`WT08_STILL_${pid}`, { timeout: 25_000 })
    })

    test('T-WT-09: `open` from a shell lands in ITS OWN session’s Files, after a switch away, without pulling you back', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      await sessionWithShell(app, page, 'ws-a')

      await runIn(
        page,
        panelTerm(page),
        withShimsAheadOfSystemOpen(
          env,
          `cd '${env.workspaces.a}'; ${leaveTimeToSwitchSessionBeforeOpenLands}open README.md`
        )
      )
      await startSessionIn(page, 'ws-b')

      const rowA = wsRows(page, 'ws-a').first()
      await expect(rowA.locator('.ws-tab-opened')).toHaveCount(1, { timeout: 45_000 })
      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)
      await rowA.click()
      await expect(rowA).toHaveClass(/\bactive\b/)
      await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('README.md', {
        timeout: 30_000
      })
      await expect(page.locator(WORKBENCH.readingBody)).toContainText('koloft-e2e-alpha')
      expect(fs.existsSync(env.openCalls)).toBe(false)
    })

    test('T-WT-10: claude dying keeps the session’s shells while its tab is kept; closing that tab kills them and drops their tabs', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      await sessionWithShell(app, page, 'ws-a')
      const [session] = await waitForCalls(env, 1)
      const pid = await panelShellPid(page, 'WT10')
      expect(processAlive(pid)).toBe(true)

      // CC§1
      killSession(session.pid, env)
      const row = wsRows(page, 'ws-a').first()
      await expect(row.locator('.ws-tab-sub')).toHaveText(ENDED_ROW_NOTE, { timeout: 40_000 })
      expect(processAlive(pid)).toBe(true)

      await closeKeptTab(page, row)
      await expect.poll(() => processAlive(pid), { timeout: 40_000 }).toBe(false)
      await expect(termBodies(page)).toHaveCount(0, { timeout: 20_000 })
    })
  })

  test.describe('a reload keeps every shell; a restart brings none back', () => {
    test('T-WT-20: a reload brings back each session’s terminal tabs on the same shells, the selected session’s and the others’, with the text each showed before, more than a screen of it, and typing still reaches them; closing a tab or its session afterwards ends it', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      const shellNamed = (id: string): ReturnType<Page['locator']> =>
        page.locator(`${WORKBENCH.panel} .wb-term[data-pty="${id}"]`)
      await sessionWithShell(app, page, 'ws-a')
      const kept = (await termBodies(page).first().getAttribute('data-pty'))!
      await runIn(page, panelTerm(page), 'for i in $(seq 1 300); do echo WT20_LINE_$i; done')
      await expect(panelTerm(page)).toContainText('WT20_LINE_300', { timeout: 25_000 })
      const keptPid = await panelShellPid(page, 'WT20KEPT')
      await openSessionTerminal(app, page)
      await expect(termBodies(page)).toHaveCount(2, { timeout: 20_000 })
      const closed = (await termBodies(page).nth(1).getAttribute('data-pty'))!
      const closedPid = await panelShellPid(page, 'WT20CLOSED')
      const [session] = await waitForCalls(env, 1)
      await sessionWithShell(app, page, 'ws-b')
      const selected = (await page
        .locator(`${WORKBENCH.panel} .wb-term:visible`)
        .getAttribute('data-pty'))!
      const selectedPid = await panelShellPid(page, 'WT20SELECTED')

      await page.reload()
      await waitBooted(page)

      await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/, { timeout: 40_000 })
      await expect
        .poll(() => terminalText(page, selected), { timeout: 40_000 })
        .toContain(`WT20SELECTED_${selectedPid}`)
      await page.locator(`${WORKBENCH.panel} .wb-tab`, { hasText: SHELL_TITLE }).click()
      await runIn(page, panelTerm(page), 'echo WT20_B_$$')
      await expect(panelTerm(page)).toContainText(`WT20_B_${selectedPid}`, { timeout: 25_000 })

      await switchToRow(page, wsRows(page, 'ws-a').first())
      const shellTabs = page.locator(`${WORKBENCH.panel} .wb-tab`, { hasText: SHELL_TITLE })
      await expect(shellTabs).toHaveCount(2, { timeout: 40_000 })
      await expect(shellNamed(kept)).toHaveCount(1)
      await expect(shellNamed(closed)).toHaveCount(1)
      expect(processAlive(keptPid)).toBe(true)
      expect(processAlive(closedPid)).toBe(true)
      await expect
        .poll(() => terminalText(page, kept), { timeout: 25_000 })
        .toMatch(/WT20_LINE_1\n/)
      expect(await terminalText(page, kept)).toContain('WT20_LINE_300')
      expect(await terminalText(page, kept)).toContain(`WT20KEPT_${keptPid}`)

      await shellTabs.nth(1).click()
      await panelTerm(page).click()
      await closeTabKey(app)
      await expect.poll(() => processAlive(closedPid), { timeout: 30_000 }).toBe(false)
      await expect(shellNamed(closed)).toHaveCount(0, { timeout: 20_000 })

      await shellTabs.first().click()
      await runIn(page, panelTerm(page), 'echo WT20_AFTER_$$')
      await expect(panelTerm(page)).toContainText(`WT20_AFTER_${keptPid}`, { timeout: 25_000 })

      killSession(session.pid, env)
      await closeKeptTab(page, wsRows(page, 'ws-a').first())
      await expect.poll(() => processAlive(keptPid), { timeout: 40_000 }).toBe(false)
    })

    test('T-WT-21: a shell whose session tab does not come back with the reload is ended, not left running', async ({
      env
    }) => {
      test.setTimeout(240_000)
      env.launchEnv.KOLOFT_TEST_NO_ADOPT = '1'
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await sessionWithShell(app, page, 'ws-a')
        const pid = await panelShellPid(page, 'WT21')

        await page.reload()
        await waitBooted(page)

        await expect.poll(() => processAlive(pid), { timeout: 40_000 }).toBe(false)
        await expect(termBodies(page)).toHaveCount(0)
      } finally {
        await quitAndClose(app)
      }
    })

    test('T-WT-12: a restart brings back no terminal tab, and the old globalTerminal key is dropped', async ({
      env
    }) => {
      test.setTimeout(300_000)
      seedGlobalTerm(env, {
        visible: true,
        tabs: [{ title: 'zsh', cwd: env.workspaces.a }]
      })
      expect(layoutOnDisk(env).globalTerminal).toBeTruthy()

      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await page.waitForLoadState('domcontentloaded')
        await waitBooted(page)
        await expect(page.locator('.wb-term')).toHaveCount(0)
        await expect(panelTerm(page)).toHaveCount(0)

        await startSessionIn(page, 'ws-a')
        const [session] = await waitForCalls(env, 1)
        await expect(termBodies(page)).toHaveCount(0)

        await runIn(page, centerTerm(page), '/open http://127.0.0.1:1/wt12')
        await expect(wbTabs(page)).toHaveCount(2, { timeout: 30_000 })
        await expect
          .poll(() => persistedTabsOnDisk(env, session.sessionId).length, { timeout: 30_000 })
          .toBe(1)

        expect(layoutOnDisk(env).globalTerminal).toBeUndefined()
      } finally {
        await app.close().catch(() => {})
      }
    })
  })

  test.describe('the cap of eight shells per conversation tab', () => {
    test('T-WT-13: the ninth terminal is refused with a notice and the eight already open survive', async ({
      app,
      page
    }) => {
      test.setTimeout(420_000)
      await startSessionIn(page, 'ws-a')

      for (let i = 0; i < 8; i++) await openSessionTerminal(app, page)
      await expect(termBodies(page)).toHaveCount(8)

      await sendShortcut(app, 'shortcut:new-terminal-tab')

      await expect(page.locator('.toast')).toContainText(
        'Terminal limit reached: at most 8 per session',
        {
          timeout: 20_000
        }
      )
      await expect(termBodies(page)).toHaveCount(8)
      await expect(wbTabs(page)).toHaveCount(9)
    })
  })

  test.describe('the panel follows the conversation tab, so the shell never moves', () => {
    test('T-WT-14: /clear leaves the shell running, with its tab and its output', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      await sessionWithShell(app, page, 'ws-a')
      const [call] = await waitForCalls(env, 1)
      await runIn(page, panelTerm(page), 'echo WT14_MARK_6060')
      await expect(panelTerm(page)).toContainText('WT14_MARK_6060', { timeout: 25_000 })
      const pid = await panelShellPid(page, 'WT14')

      await runIn(page, centerTerm(page), '/clear')
      await expect
        .poll(
          () =>
            Object.keys(layoutOnDisk(env).panels as Record<string, unknown>).filter(
              (i) => i !== call.sessionId
            ).length,
          { timeout: 60_000 }
        )
        .toBeGreaterThan(0)

      expect(processAlive(pid)).toBe(true)
      await expect(termBodies(page)).toHaveCount(1)
      await expect(panelTerm(page)).toContainText('WT14_MARK_6060')
    })

    test('T-WT-15: an in-TUI /resume leaves the shell running in the same tab', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      const targetId = seedJsonl(env, env.workspaces.a, { summary: 'WT15 resume target' })
      await sessionWithShell(app, page, 'ws-a')
      await waitForCalls(env, 1)
      const pid = await panelShellPid(page, 'WT15')

      await runIn(page, centerTerm(page), `/resume ${targetId}`)
      await expect(centerTerm(page)).toContainText(`resumed session ${targetId}`, {
        timeout: 30_000
      })

      expect(processAlive(pid)).toBe(true)
      await expect(termBodies(page)).toHaveCount(1)
      await runIn(page, panelTerm(page), 'echo WT15_ALIVE_$$')
      await expect(panelTerm(page)).toContainText(`WT15_ALIVE_${pid}`, { timeout: 25_000 })
    })

    test('T-WT-16: ⇧⌘R restarts claude and leaves the tab’s shell running', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(300_000)
      await sessionWithShell(app, page, 'ws-a')
      const [first] = await waitForCalls(env, 1)
      const pid = await panelShellPid(page, 'WT16')
      await runIn(page, panelTerm(page), 'echo WT16_BEFORE_RESTART')
      await expect(panelTerm(page)).toContainText('WT16_BEFORE_RESTART', { timeout: 25_000 })

      await sendShortcut(app, 'shortcut:restart-session')
      const calls = await waitForCalls(env, 2)
      const i = calls[1].argv.indexOf('--resume')
      expect(calls[1].argv[i + 1]).toBe(first.sessionId)

      expect(processAlive(pid)).toBe(true)
      await expect(termBodies(page)).toHaveCount(1)
      await expect(panelTerm(page)).toContainText('WT16_BEFORE_RESTART', { timeout: 25_000 })
      await runIn(page, panelTerm(page), 'echo WT16_ALIVE_$$')
      await expect(panelTerm(page)).toContainText(`WT16_ALIVE_${pid}`, { timeout: 25_000 })
    })

    for (const backend of ['claude', 'codex'] as const)
      test(`T-WT-18: after ⇧⌘R in a ${backend} tab, koloft open typed in the tab’s shell still opens the file in that tab’s Workbench`, async ({
        env
      }) => {
        test.setTimeout(300_000)
        fs.writeFileSync(path.join(env.workspaces.a, 'wt18.md'), 'WT18_FILE_BODY\n')
        if (backend === 'codex') installCodex(env)
        seedSettings(env, { hintsOff: true })
        const launches = (): number =>
          backend === 'codex' ? codexCalls(env).length : readCalls(env).length
        const app = await launchApp(env)
        try {
          const page = await app.firstWindow()
          await waitBooted(page)
          await startLocalSession(page, env, backend)
          await openSessionTerminal(app, page)
          await panelShellPid(page, 'WT18')

          await sendShortcut(app, 'shortcut:restart-session')
          await expect.poll(launches, { timeout: 40_000 }).toBe(2)
          await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-(waiting|idle)\b/, {
            timeout: 60_000
          })

          await runIn(page, panelTerm(page), 'koloft open wt18.md')
          await expect(page.locator(WORKBENCH.readingTitle)).toHaveText('wt18.md', {
            timeout: 30_000
          })
          await expect(page.locator(WORKBENCH.readingBody)).toContainText('WT18_FILE_BODY')
        } finally {
          await quitAndClose(app)
        }
      })

    test('T-WT-19: after ⇧⌘R, a tab whose shell still runs never goes to sleep for being idle, while an ordinary tab left idle after it does', async ({
      env
    }) => {
      test.setTimeout(300_000)
      env.launchEnv.KOLOFT_IDLE_MS = String(WAITING_TO_IDLE_MS)
      env.launchEnv.KOLOFT_IDLE_CLOSE_MS = String(IDLE_TO_SLEEP_MS)
      seedSettings(env, { hintsOff: true })
      const app = await launchApp(env)
      try {
        const page = await app.firstWindow()
        await waitBooted(page)
        await sessionWithShell(app, page, 'ws-a')
        await waitForCalls(env, 1)
        await panelShellPid(page, 'WT19')
        await sendShortcut(app, 'shortcut:restart-session')
        const restarted = (await waitForCalls(env, 2))[1]
        await expect(wsRows(page, 'ws-a')).toHaveClass(/\bst-waiting\b/, { timeout: 60_000 })

        await startSessionIn(page, 'ws-b')
        const ordinary = (await waitForCalls(env, 3))[2]
        await startSessionIn(page, 'ws-b')
        await expect.poll(() => processAlive(ordinary.pid), { timeout: 60_000 }).toBe(false)

        expect(processAlive(restarted.pid)).toBe(true)
      } finally {
        await quitAndClose(app)
      }
    })
  })

  test.describe('a gutter drag resizes the shell once, where the pointer is let go', () => {
    test('T-WT-17: dragging the gutter hands the shell’s pty no in-between sizes, only the one where the pointer is let go, even when the hand pauses mid-drag — a debounce was turned down because a real hand pauses longer than any sensible wait, and every in-between resize reprints the prompt into the scrollback for good', async ({
      app,
      page,
      env
    }) => {
      test.setTimeout(240_000)
      const handPauseLongerThanAnySensibleDebounceMs = 1_500
      const sizesFile = path.join(env.home, 'wt17-pty-sizes.txt')
      const ptySizes = (): string[] =>
        fs.existsSync(sizesFile)
          ? fs.readFileSync(sizesFile, 'utf8').split('\n').filter(Boolean)
          : []
      const cols = (size: string): number => Number(size.split(' ')[1])

      await sessionWithShell(app, page, 'ws-a')
      await runIn(
        page,
        panelTerm(page),
        `stty size > '${sizesFile}'; TRAPWINCH() { stty size >> '${sizesFile}'; }; echo WT17_ARMED`
      )
      await expect(panelTerm(page)).toContainText('WT17_ARMED', { timeout: 25_000 })
      await expect.poll(() => ptySizes().length).toBeGreaterThanOrEqual(1)

      const gutter = page.locator('.center-row .gutter-v').last()
      const box = (await gutter.boundingBox())!
      const y = box.y + box.height / 2
      const before = ptySizes()
      await page.mouse.move(box.x + box.width / 2, y)
      await page.mouse.down()
      await page.mouse.move(box.x - 100, y, { steps: 10 })
      await page.waitForTimeout(handPauseLongerThanAnySensibleDebounceMs)
      await page.mouse.move(box.x - 200, y, { steps: 10 })
      await page.waitForTimeout(handPauseLongerThanAnySensibleDebounceMs)
      expect(ptySizes()).toHaveLength(before.length)
      await page.mouse.up()

      await expect.poll(ptySizes, { timeout: 10_000 }).toHaveLength(before.length + 1)
      await page.waitForTimeout(handPauseLongerThanAnySensibleDebounceMs)
      const after = ptySizes()
      expect(after).toHaveLength(before.length + 1)
      expect(cols(after[after.length - 1])).toBeGreaterThan(cols(before[before.length - 1]))
    })
  })
})
