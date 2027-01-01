import fs from 'fs'
import http from 'http'
import { execFileSync } from 'child_process'
import type { AddressInfo } from 'net'
import path from 'path'
import type { Locator, Page } from '@playwright/test'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import {
  addCodexAccount,
  codexMissingWhoseCheckAnswersOnlyWhenLetGo,
  installAgy,
  installCodex,
  installCodexWithNoAccount,
  ownersGemini,
  seedSettings,
  type E2EEnv
} from './helpers/env'
import { codexCalls } from './helpers/codex'
import {
  agentRow,
  chooseBackend,
  expectNoCodexWhileTheCheckIsOutNorAfter,
  openPicker,
  seedJsonl,
  sendShortcut,
  settingsOnDisk,
  snap,
  terminalText,
  termIds,
  waitBooted,
  waitForCalls,
  wsRows
} from './helpers/p1'

const BEAT_FOR_A_MODAL_THAT_MUST_NOT_OPEN_MS = 3000
const SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS = 1500
const HOUR = 3_600_000
const DAY = 24 * HOUR
const CHROMIUM_KEYCODE_OF_A_KEY_THE_INPUT_METHOD_TOOK = 229
const FAKE_INSTALLER = path.join(__dirname, 'fixtures', 'fake-tool-installer.js')

function codexInstalledOnlyLater(env: E2EEnv): string {
  const codex = path.join(env.home, '.local', 'bin', 'codex')
  env.launchEnv.KOLOFT_CODEX_CMD = codex
  env.launchEnv.CODEX_HOME = path.join(env.home, '.codex')
  env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = FAKE_INSTALLER
  return codex
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

function firstRun(env: E2EEnv, settings: Record<string, unknown> = {}): void {
  fs.writeFileSync(
    path.join(env.userData, 'layout.json'),
    JSON.stringify({
      version: 6,
      workspaces: [],
      workbench: { defaultOpen: true },
      members: [],
      panels: {}
    })
  )
  seedSettings(env, { onboardingSeen: false, ...settings })
}

function terminalSession(env: E2EEnv, folder: string, title: string, ago: number): string {
  return seedJsonl(env, folder, { summary: title, mtime: Date.now() - ago, owned: false })
}

function codexThreadIn(env: E2EEnv, folder: string, title: string, agoSeconds: number): void {
  const now = Math.floor(Date.now() / 1000)
  const id = `0199a1b2-c3d4-7e5f-8a6b-${String(agoSeconds).padStart(12, '0')}`
  const saved = path.join(env.home, '.codex', 'sessions')
  fs.mkdirSync(saved, { recursive: true })
  fs.writeFileSync(
    path.join(saved, id + '.json'),
    JSON.stringify({
      id,
      cwd: folder,
      name: title,
      preview: title,
      createdAt: now - agoSeconds,
      updatedAt: now - agoSeconds,
      turns: []
    })
  )
}

// CC§7
async function answerEveryProbeOk(): Promise<{ base: string; close(): Promise<void> }> {
  const reset = String(Math.floor(Date.now() / 1000) + 7200)
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () =>
      res
        .writeHead(200, {
          'content-type': 'application/json',
          'anthropic-ratelimit-unified-5h-utilization': '0.1',
          'anthropic-ratelimit-unified-7d-utilization': '0.2',
          'anthropic-ratelimit-unified-5h-status': 'allowed',
          'anthropic-ratelimit-unified-7d-status': 'allowed',
          'anthropic-ratelimit-unified-5h-reset': reset,
          'anthropic-ratelimit-unified-7d-reset': reset
        })
        .end('{}')
    )
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const { port } = server.address() as AddressInfo
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((ok) => server.close(() => ok()))
  }
}

// PLATFORM§2
function shellFilesPutTheOwnToolsFirst(env: E2EEnv): void {
  fs.writeFileSync(path.join(env.home, '.zprofile'), `export PATH="${env.fakeBin}:$PATH"\n`)
}

async function expectRefusedAtThePromptOf(
  page: Page,
  tabId: string,
  command: string,
  agent: string
): Promise<void> {
  await page.evaluate(([id, line]) => window.api.terminal.write(id, line), [tabId, `${command}\r`])
  await expect
    .poll(() => terminalText(page, tabId), { timeout: 25_000 })
    .toContain(`Start interactive ${agent} from the sidebar`)
}

function welcome(page: Page): Locator {
  return page.locator('.wl')
}

async function expectStep(page: Page, n: number): Promise<void> {
  await expect(welcome(page)).toHaveAttribute('data-step', String(n), { timeout: 20_000 })
}

function primary(page: Page): Locator {
  return welcome(page).locator('[data-welcome-go]').first()
}

function agentCard(page: Page, name: string): Locator {
  return welcome(page)
    .locator('.wl-agent')
    .filter({
      has: page.locator('.wl-agent-name', { hasText: new RegExp(`^${name}$`) })
    })
}

async function advanceTo(page: Page, step: number): Promise<void> {
  await expectStep(page, 1)
  for (let n = 1; n < step; n++) {
    await expect(primary(page)).toBeEnabled({ timeout: 20_000 })
    await primary(page).click()
    await expectStep(page, n + 1)
  }
}

async function recordEveryChipText(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = []
    ;(window as unknown as { chipTexts: string[] }).chipTexts = seen
    new MutationObserver(() => {
      const text = document.querySelector('.wl[data-step="2"] .wl-chip')?.textContent
      if (text && seen[seen.length - 1] !== text) seen.push(text)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  return () => page.evaluate(() => (window as unknown as { chipTexts: string[] }).chipTexts)
}

function sidebarFolders(page: Page): Locator {
  return page.locator('.isl-sessions .ws-name')
}

function emptyFolderButton(page: Page): Locator {
  return page.locator('.w-empty button[data-default="true"]')
}

// PLATFORM§18
async function pressTabWhileComposingThenCommit(
  page: Page,
  pinyin: string,
  word: string
): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Input.imeSetComposition', {
    text: pinyin,
    selectionStart: pinyin.length,
    selectionEnd: pinyin.length
  })
  const tab = {
    key: 'Tab',
    code: 'Tab',
    windowsVirtualKeyCode: CHROMIUM_KEYCODE_OF_A_KEY_THE_INPUT_METHOD_TOOK
  }
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...tab })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...tab })
  await cdp.send('Input.insertText', { text: word })
}

async function showWelcomeAgain(page: Page): Promise<void> {
  await page.locator('.tb-ico[title="Settings"]').click()
  await page.locator('.set-ni', { hasText: 'Welcome' }).click()
  await page
    .locator('.settings-modal .set-row button.mini', { hasText: 'Show welcome again' })
    .click()
}

async function openDefaultMethod(page: Page): Promise<Locator> {
  await page.locator('.tb-ico[title="Settings"]').click()
  await page.getByRole('tab', { name: 'Sessions', exact: true }).click()
  return page.getByRole('button', { name: 'Default session method' })
}

test.describe('first-run help: the welcome and Settings ▸ Welcome', () => {
  test('T-OB-01: a first run opens the welcome over the whole window, the four agents side by side, the one on this Mac ready and the rest offered to install; with Reduce motion on nothing on it moves without end', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      await expect(welcome(page).locator('.wl-title')).toHaveAccessibleName(
        'Three agents. One window.'
      )
      await expect(welcome(page).locator('.wl-sub')).toHaveText(
        'Koloft runs Claude Code, Codex and Antigravity.'
      )
      await expect(welcome(page).locator('.wl-agent-name')).toHaveText([
        'Claude Code',
        'Codex',
        'Antigravity CLI'
      ])
      await expect(agentCard(page, 'Claude Code')).toHaveClass(/\bready\b/, { timeout: 20_000 })
      for (const missing of ['Codex', 'Antigravity CLI']) {
        await expect(agentCard(page, missing)).toContainText('Not on this Mac')
        await expect(
          agentCard(page, missing).locator('button', { hasText: 'Install' })
        ).toBeVisible()
      }
      await expect(welcome(page).locator('.wl-skip')).toContainText('Skip setup')
      const endlessMotions = (): Promise<number> =>
        page.evaluate(
          () =>
            document
              .getAnimations()
              .filter((a) => a.effect?.getComputedTiming().iterations === Infinity).length
        )
      expect(await endlessMotions()).toBeGreaterThan(0)
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect.poll(endlessMotions).toBe(0)
      await page.emulateMedia({ reducedMotion: null })
      await snap(page, 'T-OB-01')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-02: screen 2 pins the folders used in the last two weeks (a gone or stale folder never) and brings their terminal sessions into the sidebar, grey, never saying it found nothing while it still reads them', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env)
    terminalSession(env, env.workspaces.a, 'A one', 2 * HOUR)
    terminalSession(env, env.workspaces.a, 'A two', 3 * HOUR)
    terminalSession(env, env.workspaces.b, 'B one', DAY)
    terminalSession(env, path.join(env.home, 'deleted-ws'), 'Deleted one', HOUR)
    const stale = path.join(env.home, 'stale')
    fs.mkdirSync(stale)
    terminalSession(env, stale, 'Stale one', 40 * DAY)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      const chipTexts = await recordEveryChipText(page)
      await advanceTo(page, 2)

      await expect(sidebarFolders(page)).toHaveText(['ws-a', 'ws-b'], { timeout: 20_000 })
      const rows = welcome(page).locator('.wl-row-t')
      await expect(rows).toHaveText(['A one', 'A two', 'B one'], { timeout: 20_000 })
      await expect(welcome(page).locator('.wl-chip')).toHaveText(/Found 3 sessions in 2 folders/)
      expect((await chipTexts()).filter((t) => /Found 0 sessions/.test(t))).toEqual([])
      await expect(page.locator('.isl-sessions .ws-tab.cold', { hasText: 'A one' })).toHaveCount(1)
      await expect(welcome(page)).not.toContainText('Deleted one')
      await expect(welcome(page)).not.toContainText('Stale one')
      await expect(welcome(page).locator('.wl-key')).toContainText('Grey: started in your terminal')
      await snap(page, 'T-OB-02')
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§15 AGY§8
  test('T-OB-17: the welcome also finds the folders Codex and Antigravity were used in, with no Claude Code history at all, and counts each agent’s sessions', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env)
    installCodex(env)
    installAgy(env)
    codexThreadIn(env, env.workspaces.a, 'Codex in ws-a', 60)
    fs.mkdirSync(path.join(env.home, 'agy-ws'))
    const agyFolder = fs.realpathSync(path.join(env.home, 'agy-ws'))
    const agyApp = path.join(ownersGemini(env), 'antigravity-cli')
    fs.mkdirSync(agyApp, { recursive: true })
    fs.writeFileSync(
      path.join(agyApp, 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [agyFolder], modelProvider: 'gemini' })
    )
    execFileSync(
      process.execPath,
      [path.join(__dirname, 'fixtures', 'fake-agy.js'), '-p', 'Antigravity in agy-ws'],
      {
        cwd: agyFolder,
        env: { ...env.launchEnv, PWD: agyFolder, GEMINI_API_KEY: 'fake-gemini-key' }
      }
    )

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      for (const agent of ['Codex', 'Antigravity CLI'])
        await expect(agentCard(page, agent)).toContainText('1 session · 1 folder', {
          timeout: 20_000
        })
      await expect(agentCard(page, 'Claude Code')).toContainText('No sessions yet')

      await advanceTo(page, 2)
      await expect(sidebarFolders(page)).toHaveText(['agy-ws', 'ws-a'], {
        timeout: 20_000
      })
      await snap(page, 'T-OB-17')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-03: with no history behind it, screen 2 is a plain folder pick that pins the chosen folder, and offers a folder on another machine', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 2)
      await expect(welcome(page).locator('.wl-title')).toHaveAccessibleName(
        'Pick a folder to work in.'
      )
      await expect(primary(page)).toHaveText(/Choose Folder…/)

      await welcome(page)
        .locator('button', { hasText: 'A folder on another machine (SSH)' })
        .click()
      await expect(page.locator('.modal.remotews')).toBeVisible({ timeout: 20_000 })
      await page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } })
      await expect(page.locator('.modal.remotews')).toHaveCount(0)
      await expectStep(page, 2)

      fs.writeFileSync(env.fileDialogFile, env.workspaces.a + '\n')
      await primary(page).click()
      await expect(sidebarFolders(page)).toHaveText(['ws-a'], { timeout: 20_000 })
      await expect(welcome(page).locator('.wl-chip')).toHaveText(/ws-a is pinned/)
      await expect(primary(page)).toHaveText(/Continue/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-04: Skip setup (or Esc) ends the welcome for good and leaves the plain app', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env)

    const app1 = await launchApp(env)
    try {
      const page = await app1.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      await page.keyboard.press('Escape')

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(page.locator('.w-empty .big')).toHaveText('No workspace yet')
      await expect.poll(() => settingsOnDisk(env).onboardingSeen, { timeout: 20_000 }).toBe(true)
    } finally {
      await quitAndClose(app1)
    }

    const app2 = await launchApp(env)
    try {
      const page = await app2.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expect(page.locator('.w-empty .big')).toHaveText('No workspace yet', {
        timeout: 20_000
      })
      await expect(welcome(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app2)
    }
  })

  // CC§10
  test('T-OB-05: the last screen resumes the newest terminal session with its own agent, says sessions skip the step-by-step asking, and Claude Code’s own first-run page is marked done', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { skipPermissionsAgreed: false })
    terminalSession(env, env.workspaces.a, 'Older one', DAY)
    const newest = terminalSession(env, env.workspaces.a, 'Fix login bug', 2 * HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 4)
      await expect(welcome(page).locator('.wl-title')).toHaveAccessibleName(
        'Built for you. And for your agents.'
      )
      await expect(primary(page)).toHaveText(/Resume “Fix login bug”/)
      await expect(welcome(page).locator('.wl-perm')).toContainText(
        'Sessions run each step without stopping to ask.'
      )
      await expect(welcome(page).locator('.wl-phone')).toContainText('Discord')
      await snap(page, 'T-OB-05')
      await page.keyboard.press('Enter')

      const [call] = await waitForCalls(env, 1)
      expect(call.argv).toContain(newest)
      expect(call.cwd).toBe(env.workspaces.a)
      expect(
        JSON.parse(fs.readFileSync(path.join(env.home, '.claude.json'), 'utf8'))
          .hasCompletedOnboarding
      ).toBe(true)
      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect.poll(() => settingsOnDisk(env).onboardingSeen, { timeout: 20_000 }).toBe(true)
      expect(settingsOnDisk(env).skipPermissionsAgreed).toBe(true)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-24: with Discord turned off in Settings ▸ Plugins, the last screen shows no phone inviting the owner to connect Discord', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { pluginsOn: { discord: false } })
    terminalSession(env, env.workspaces.a, 'Fix login bug', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 4)
      await expect(primary(page)).toHaveText(/Resume “Fix login bug”/)
      await expect(welcome(page).locator('.wl-cue')).toHaveCount(2)
      await expect(welcome(page).locator('.wl-phone')).toHaveCount(0)
      await expect(welcome(page)).not.toContainText('Discord')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-25: with Discord already set up and the butler renamed, the last screen’s phone names the butler by its name and does not ask to connect Discord', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, {
      butler: { name: 'Jeeves', formerNames: ['Alfred'] },
      discord: { channel: { guildId: '111', channelId: '222', name: 'koloft-all' } }
    })
    terminalSession(env, env.workspaces.a, 'Fix login bug', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 4)
      const phone = welcome(page).locator('.wl-phone')
      const cue = welcome(page).locator('.wl-cue.c-al')
      await expect(phone).toContainText('Hi, I’m Jeeves.')
      await expect(cue).toHaveText('Jeeves on your phone, through Discord')
      await expect(welcome(page)).not.toContainText('Alfred')
      await expect(phone).not.toContainText(/connect/i)
      await expect(cue).not.toContainText(/connect/i)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-20: someone who already pinned folders but never finished the old welcome is not stopped by the new one after an upgrade', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedSettings(env, { onboardingSeen: false })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expect(sidebarFolders(page)).toHaveText(['ws-a', 'ws-b'], { timeout: 20_000 })
      await page.waitForTimeout(BEAT_FOR_A_MODAL_THAT_MUST_NOT_OPEN_MS)
      await expect(welcome(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-18: a sentence typed on the last screen starts a new session with it as the first prompt, in the session’s folder, Tab walks the four agents, and with asking on the line says what each agent asks about', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env)
    terminalSession(env, env.workspaces.a, 'Fix login bug', 2 * HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 4)
      const ask = welcome(page).locator('.wl-ask input')
      const tag = welcome(page).locator('.wl-agtag')
      const perm = welcome(page).locator('.wl-perm')
      await expect(tag).toContainText('Claude')
      await perm.locator('button', { hasText: /risky steps/ }).click()
      await expect(perm).toContainText(/Claude Code asks only about risky steps.*Shift\+Tab/)
      await expect(perm.locator('button')).toHaveText('Don’t ask')
      await expect.poll(() => settingsOnDisk(env).skipPermissions, { timeout: 20_000 }).toBe(false)

      await ask.press('Tab')
      await expect(tag).toContainText('Codex')
      await expect(perm).toContainText(/Codex asks only about some steps/)
      await ask.press('Tab')
      await expect(tag).toContainText('Antigravity')
      await expect(perm).toContainText(/before each step/)
      await ask.press('Tab')
      await expect(tag).toContainText('Claude')

      await ask.fill('explain this project')
      await ask.press('Enter')
      const [call] = await waitForCalls(env, 1)
      expect(call.argv).toContain('explain this project')
      expect(call.argv).not.toContain('--resume')
      expect(call.cwd).toBe(env.workspaces.a)
      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-06: with no agent installed, screen 1 offers to install each one, never through npm, and screen 3 installs before it signs in; an install that goes quiet is stopped, says so, and offers the button again', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env, { accounts: [] })
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = FAKE_INSTALLER
    env.launchEnv.KOLOFT_INSTALL_SILENCE_MS = '3000'
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      for (const agent of ['Claude Code', 'Codex', 'Antigravity CLI'])
        await expect(agentCard(page, agent)).toContainText('Not on this Mac', { timeout: 20_000 })
      await expect(welcome(page).locator('.wl-chip')).toHaveText(/0 of 3 ready/)
      await expect(welcome(page)).not.toContainText('npm')
      await snap(page, 'T-OB-06')

      await advanceTo(page, 3)
      await expect(primary(page)).toHaveText(/Install Claude and sign in/)
      await expect(welcome(page).locator('.wl-sign')).toContainText(
        'Koloft installs Claude Code first.'
      )

      await primary(page).click()
      await expect(welcome(page).locator('.wl-sign-text.bad')).toContainText(
        'The Claude Code install did not finish',
        { timeout: 20_000 }
      )
      await expect(primary(page)).toHaveText(/Install Claude and sign in/)
      await expect(primary(page)).toBeEnabled()
      const installer = Number(fs.readFileSync(stalls, 'utf8'))
      await expect.poll(() => isRunning(installer), { timeout: 10_000 }).toBe(false)
      expect(fs.existsSync(env.claudeCalls)).toBe(false)
    } finally {
      await quitAndClose(app)
    }
  })

  // CODEX§22
  test('T-OB-14: Install on a screen 1 card runs the installer in a terminal tab while the welcome steps aside; a failed install keeps the tab and its error, refuses claude, codex and agy at the prompt it left, and with no folder yet ⌘N there says to add one; a good one closes it and the card turns ready', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env)
    codexInstalledOnlyLater(env)
    shellFilesPutTheOwnToolsFirst(env)
    for (const tool of ['codex', 'agy'])
      fs.symlinkSync(
        path.join(__dirname, 'fixtures', `fake-${tool}.js`),
        path.join(env.fakeBin, tool)
      )
    const failing = path.join(env.home, 'fake-tool-installer-fails')
    fs.writeFileSync(failing, '')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      const install = agentCard(page, 'Codex').locator('button', { hasText: 'Install' })

      await install.click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      await expect(welcome(page)).toHaveCount(0)
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 30_000 })
        .toContain('Could not resolve host')
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      await expect(page.locator('.wl-aside')).toBeVisible()

      await expectRefusedAtThePromptOf(page, tabId, 'claude', 'Claude')
      await expectRefusedAtThePromptOf(page, tabId, 'codex', 'Codex')
      await expectRefusedAtThePromptOf(page, tabId, 'agy', 'Antigravity')
      await sendShortcut(app, 'shortcut:new-session')
      await expect(page.locator('.toast')).toContainText('No workspace yet — add one first')
      await expect(page.locator('.wl-aside')).toBeVisible()

      fs.rmSync(failing)
      await page.evaluate((id) => window.api.terminal.write(id, 'exit\r'), tabId)
      await expectStep(page, 1)
      await install.click()
      await expect(agentCard(page, 'Codex')).toHaveClass(/\bready\b/, { timeout: 30_000 })
      await expect(page.locator('.wl-aside')).toHaveCount(0)
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe(
        'codex\ncodex\n'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14g: with a folder pinned, ⌘N at the prompt an install stopped with Ctrl-C left opens a session the person sees: the welcome ends there, bar at the top included, stays away when the install tab closes, and ⌘P and ⌘, work in that session', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env)
    codexInstalledOnlyLater(env)
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      await agentCard(page, 'Codex').locator('button', { hasText: 'Install' }).click()
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()

      await advanceTo(page, 3)
      await welcome(page).locator('.wl-seg button', { hasText: 'Codex' }).click()
      await primary(page).click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      fs.rmSync(stalls)
      await page.evaluate((id) => window.api.terminal.write(id, '\x03'), tabId)
      await page.evaluate((id) => window.api.terminal.write(id, 'echo shell-is-back\r'), tabId)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 20_000 })
        .toMatch(/^shell-is-back$/m)

      await sendShortcut(app, 'shortcut:new-session')
      await expect(wsRows(page, 'ws-a').and(page.locator('.active'))).toHaveCount(1, {
        timeout: 30_000
      })
      await waitForCalls(env, 1)
      await expect(welcome(page)).toHaveCount(0)
      await expect(page.locator('.wl-aside')).toHaveCount(0)
      await expect.poll(() => settingsOnDisk(env).onboardingSeen).toBe(true)

      await page.evaluate((id) => window.api.terminal.write(id, 'exit\r'), tabId)
      await expect.poll(() => termIds(page), { timeout: 20_000 }).not.toContain(tabId)
      await expect(welcome(page)).toHaveCount(0)

      await sendShortcut(app, 'shortcut:command-palette')
      const palette = page.locator('.modal.palette')
      await expect(palette.getByRole('textbox', { name: 'Ask or jump' })).toBeFocused()
      await page.keyboard.press('Escape')
      await expect(palette).toHaveCount(0)
      await sendShortcut(app, 'shortcut:open-settings')
      await expect(page.locator('.settings-modal')).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14b: Install clicked again while its installer still runs brings back that installer’s tab and starts no second one; once Ctrl-C has stopped that installer, Install runs it again', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env)
    codexInstalledOnlyLater(env)
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      const install = agentCard(page, 'Codex').locator('button', { hasText: 'Install' })

      await install.click()
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()
      await expectStep(page, 1)

      await install.click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      expect(await termIds(page)).toEqual([tabId])
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe('codex\n')

      fs.rmSync(stalls)
      await page.evaluate((id) => window.api.terminal.write(id, '\x03'), tabId)
      await page.evaluate((id) => window.api.terminal.write(id, 'echo shell-is-back\r'), tabId)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 20_000 })
        .toMatch(/^shell-is-back$/m)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()
      await expectStep(page, 1)
      await install.click()
      await expect(agentCard(page, 'Codex')).toHaveClass(/\bready\b/, { timeout: 30_000 })
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe(
        'codex\ncodex\n'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14c: Install and sign in clicked while that agent’s card install still runs starts no second installer', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env, { accounts: [] })
    codexInstalledOnlyLater(env)
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      await agentCard(page, 'Codex').locator('button', { hasText: 'Install' }).click()
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()

      await advanceTo(page, 3)
      await welcome(page).locator('.wl-seg button', { hasText: 'Codex' }).click()
      await expect(primary(page)).toHaveText(/Install Codex and sign in/)
      await primary(page).click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      expect(await termIds(page)).toEqual([tabId])
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe('codex\n')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14e: Install Claude and sign in clicked while Claude’s card install still runs brings back that tab in place of the browser sign-in, and starts no second installer', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env, { accounts: [] })
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = FAKE_INSTALLER
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expectStep(page, 1)
      await agentCard(page, 'Claude Code').locator('button', { hasText: 'Install' }).click()
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()

      await advanceTo(page, 3)
      await expect(primary(page)).toHaveText(/Install Claude and sign in/)
      await primary(page).click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      expect(await termIds(page)).toEqual([tabId])
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe(
        'claude\n'
      )
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()
      await expect(primary(page)).toHaveText(/Show the sign-in tab/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14f: Install Claude and sign in clicked again from a replayed welcome while the first one still installs Claude in the background keeps that install running and starts no second installer', async ({
    env
  }) => {
    test.setTimeout(120_000)
    firstRun(env, { accounts: [] })
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = FAKE_INSTALLER
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      await expect(primary(page)).toHaveText(/Install Claude and sign in/)
      await primary(page).click()
      await expect(welcome(page)).toContainText('Installing Claude Code, then your browser opens…')
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      const installer = Number(fs.readFileSync(stalls, 'utf8'))

      await page.keyboard.press('Escape')
      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await page.locator('.tb-ico[title="Settings"]').click()
      await page.locator('.set-ni', { hasText: 'Welcome' }).click()
      await page
        .locator('.settings-modal .set-row button.mini', { hasText: 'Show welcome again' })
        .click()
      await advanceTo(page, 3)
      await expect(primary(page)).toHaveText(/Install Claude and sign in/)
      await primary(page).click()
      await expect(welcome(page)).toContainText('Installing Claude Code, then your browser opens…')
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      expect(isRunning(installer)).toBe(true)
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe(
        'claude\n'
      )
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-14d: Install in Settings ▸ Accounts clicked while that agent’s sign-in tab still installs it starts no second installer; once Ctrl-C has stopped that install, codex typed there is refused, ⌘N opens a session, and Install runs it again', async ({
    env
  }) => {
    test.setTimeout(120_000)
    env.launchEnv.KOLOFT_TEST_TOOL_INSTALLER = FAKE_INSTALLER
    const stalls = path.join(env.home, 'fake-tool-installer-stalls')
    fs.writeFileSync(stalls, '')
    const installs = path.join(env.home, 'fake-tool-installs.txt')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const codexAccounts = page
        .locator('.set-grp', { hasText: /^Codex$/ })
        .locator('xpath=following-sibling::div[contains(@class,"acct-section")][1]')
      const openAccounts = async (): Promise<void> => {
        await page.locator('.tb-ico[title="Settings"]').click()
        await page.getByRole('tab', { name: 'Accounts', exact: true }).click()
        await expect(codexAccounts).toBeVisible({ timeout: 20_000 })
      }

      await openAccounts()
      await codexAccounts.locator('.acct-foot button', { hasText: 'Sign in to Codex' }).click()
      await codexAccounts.locator('.acct-add input').fill('work')
      await codexAccounts.locator('.acct-add-actions button', { hasText: /^Sign in$/ }).click()
      await expect.poll(() => fs.readFileSync(stalls, 'utf8'), { timeout: 20_000 }).not.toBe('')
      await expect.poll(() => termIds(page), { timeout: 20_000 }).toHaveLength(1)
      const [tabId] = await termIds(page)

      if (!(await codexAccounts.isVisible())) await openAccounts()
      await codexAccounts.locator('.choice').click()
      await page.waitForTimeout(SETTLE_FOR_A_TAB_THAT_MUST_STAY_OPEN_MS)
      expect(await termIds(page)).toEqual([tabId])
      expect(fs.readFileSync(installs, 'utf8')).toBe('codex\n')

      fs.rmSync(stalls)
      await page.evaluate((id) => window.api.terminal.write(id, '\x03'), tabId)
      await page.evaluate((id) => window.api.terminal.write(id, 'echo shell-is-back\r'), tabId)
      await expect
        .poll(() => terminalText(page, tabId), { timeout: 20_000 })
        .toMatch(/^shell-is-back$/m)
      await expectRefusedAtThePromptOf(page, tabId, 'codex', 'Codex')
      const picker = await openPicker(app, page)
      await expect(picker.locator('[role="option"][aria-selected="true"]')).toContainText('ws-a')
      await chooseBackend(page, 'default')
      await expect(wsRows(page, 'ws-a').and(page.locator('.active'))).toHaveCount(1, {
        timeout: 30_000
      })
      await waitForCalls(env, 1)
      if (!(await codexAccounts.isVisible())) await openAccounts()
      await codexAccounts.locator('.choice').click()
      await expect
        .poll(() => fs.readFileSync(installs, 'utf8'), { timeout: 20_000 })
        .toBe('codex\ncodex\n')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-23: with no agent on this Mac, a folder’s empty panel offers the four installs in place of the grey button; one click installs in a terminal tab, and the panel comes back lit with no card flashing back', async ({
    env
  }) => {
    test.setTimeout(180_000)
    env.launchEnv.KOLOFT_TEST_CLAUDE_PROBE = 'missing'
    codexInstalledOnlyLater(env)
    addCodexAccount(env, '{}')

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const panel = page.locator('.w-empty')
      const cards = panel.locator('.ob-choices .choice')
      await expect(cards).toHaveText([/^Claude/, /^Codex/, /^Antigravity/], {
        timeout: 30_000
      })
      await expect(panel.locator('button[data-default]')).toHaveCount(0)
      await expect(panel).not.toContainText('Unavailable')
      await snap(page, 'T-OB-23')

      await page.evaluate(() => {
        const seen = window as unknown as { panelLeft?: boolean; cardsCameBack?: boolean }
        new MutationObserver(() => {
          if (!document.querySelector('.w-empty')) seen.panelLeft = true
          else if (seen.panelLeft && document.querySelector('.w-empty .ob-choices'))
            seen.cardsCameBack = true
        }).observe(document.body, { childList: true, subtree: true })
      })
      await cards.filter({ hasText: /^Codex/ }).click()
      await expect(panel.locator('button[data-default]')).toBeEnabled({ timeout: 30_000 })
      await expect(cards).toHaveCount(0)
      expect(
        await page.evaluate(() => {
          const seen = window as unknown as { panelLeft?: boolean; cardsCameBack?: boolean }
          return { panelLeft: !!seen.panelLeft, cardsCameBack: !!seen.cardsCameBack }
        })
      ).toEqual({ panelLeft: true, cardsCameBack: false })
      expect(fs.readFileSync(path.join(env.home, 'fake-tool-installs.txt'), 'utf8')).toBe('codex\n')
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030 CC§7
  test('T-OB-07: with no Koloft account, screen 3 signs in to Claude in the browser in one press, names the account Claude, and moves on by itself', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { accounts: [], assist: null })
    const probe = await answerEveryProbeOk()
    env.launchEnv.KOLOFT_PROBE_BASE_URL = probe.base
    terminalSession(env, env.workspaces.a, 'A one', HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      await expect(welcome(page).locator('.wl-chip')).toHaveText(/One step needs you/)
      await expect(welcome(page).locator('.wl-sign')).toContainText('The account is named “Claude”')
      await expect(primary(page)).toHaveText(/Sign in to Claude/)
      await snap(page, 'T-OB-07')

      await page.keyboard.press('Enter')
      await expectStep(page, 4)
      await expect
        .poll(() =>
          ((settingsOnDisk(env).accounts ?? []) as { name: string; kind: string }[]).map((a) => [
            a.name,
            a.kind
          ])
        )
        .toEqual([['Claude', 'oauth']])
      expect(settingsOnDisk(env).assist).toEqual({})
    } finally {
      await quitAndClose(app)
      await probe.close()
    }
  })

  // ADR-0030 CODEX§15
  test('T-OB-11: with Codex used last, screen 3 picks Codex and signs in through a terminal tab with the welcome stepped aside, then comes back on its own', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { accounts: [], assist: null })
    installCodex(env)
    seedSettings(env, { accounts: [] })
    terminalSession(env, env.workspaces.a, 'Claude one', 3 * DAY)
    codexThreadIn(env, env.workspaces.a, 'Codex one', 600)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      await expect(welcome(page).locator('.wl-seg button.on')).toContainText('Codex')
      await expect(welcome(page).locator('.wl-seg button.on')).toContainText('last used')
      await expect(primary(page)).toHaveText(/Sign in to Codex/)

      await primary(page).click()
      await expect
        .poll(() => fs.existsSync(path.join(env.userData, 'codex-homes', 'Codex', 'auth.json')), {
          timeout: 30_000
        })
        .toBe(true)
      await expectStep(page, 4)
      await expect(page.locator('.wl-aside')).toHaveCount(0)
      await expect
        .poll(() => ((settingsOnDisk(env).accounts ?? []) as { name: string }[]).map((a) => a.name))
        .toEqual(['Codex'])
      await expect(primary(page)).toHaveText(/Resume “Codex one”/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-21: with Codex used last but switched off in Settings ▸ Sessions, the welcome never offers it: screen 3 has no Codex tab, the last screen resumes the newest other session, and Tab walks past Codex', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, {
      sessionMethods: {
        defaultBackend: 'claude',
        enabled: { claude: true, codex: false, agy: true }
      }
    })
    installCodex(env)
    terminalSession(env, env.workspaces.a, 'Claude one', 3 * DAY)
    codexThreadIn(env, env.workspaces.a, 'Codex one', 600)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      const tabs = welcome(page).locator('.wl-seg button')
      await expect(tabs).toHaveText([/Claude Code/, /Antigravity/])
      await expect(welcome(page).locator('.wl-seg button.on')).toContainText('Claude Code')
      await expect(primary(page)).toBeEnabled()
      await primary(page).click()
      await expectStep(page, 4)
      await expect(primary(page)).toHaveText(/Resume “Claude one”/)
      const ask = welcome(page).locator('.wl-ask input')
      const tag = welcome(page).locator('.wl-agtag')
      await expect(tag).toContainText('Claude')
      await ask.press('Tab')
      await expect(tag).toContainText('Antigravity')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-26: the agent clicked last on screen 3, though not signed in, is what an empty folder’s button offers once Skip setup closes the welcome; on a welcome shown again the one Tab picked last takes its place at Esc, while Shift+Tab, a Tab that belongs to an input method and one pressed as the welcome fades out pick none; which agents are on never changes', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const enabled = { claude: true, codex: true, agy: false }
    firstRun(env, { hintsOff: true, sessionMethods: { defaultBackend: 'claude', enabled } })
    installCodexWithNoAccount(env)
    terminalSession(env, env.workspaces.a, 'Claude one', 2 * HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      const tabs = welcome(page).locator('.wl-seg button')
      await tabs.filter({ hasText: 'Claude Code' }).click()
      await tabs.filter({ hasText: 'Codex' }).click()
      await expect(primary(page)).toHaveText(/Sign in to Codex/)
      await welcome(page).locator('.wl-skip').click()

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(emptyFolderButton(page)).toHaveText('＋ New Codex session', { timeout: 20_000 })
      await expect
        .poll(() => settingsOnDisk(env).sessionMethods, { timeout: 20_000 })
        .toEqual({ defaultBackend: 'codex', enabled })

      await showWelcomeAgain(page)
      await advanceTo(page, 4)
      const ask = welcome(page).locator('.wl-ask input')
      const tag = welcome(page).locator('.wl-agtag')
      await expect(tag).toContainText('Claude')
      await ask.press('Tab')
      await expect(tag).toContainText('Codex')
      await ask.press('Tab')
      await expect(tag).toContainText('Claude')
      await ask.press('Shift+Tab')
      await expect(primary(page)).toBeFocused()
      await expect(tag).toContainText('Claude')
      await ask.focus()
      await pressTabWhileComposingThenCommit(page, 'nihao', '你好')
      await expect(ask).toHaveValue('你好')
      await expect(tag).toContainText('Claude')
      await expect(ask).toBeFocused()
      const closeWithATabRightBehindIt = [page.keyboard.press('Escape'), page.keyboard.press('Tab')]
      await Promise.all(closeWithATabRightBehindIt)

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(emptyFolderButton(page)).toHaveText('＋ New Claude session', { timeout: 20_000 })
      await expect
        .poll(() => settingsOnDisk(env).sessionMethods, { timeout: 20_000 })
        .toEqual({ defaultBackend: 'claude', enabled })
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-27: the agent picked by clicking the label beside the last screen’s prompt box runs the session Start opens, and is then the Default method in Settings ▸ Sessions', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { hintsOff: true })
    installCodex(env)
    terminalSession(env, env.workspaces.a, 'Claude one', 2 * HOUR)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 4)
      const tag = welcome(page).locator('.wl-agtag')
      await expect(tag).toContainText('Claude')
      await tag.click()
      await expect(tag).toContainText('Codex')
      await welcome(page).locator('.wl-ask input').fill('explain this project')
      await welcome(page).getByRole('button', { name: 'Start', exact: true }).click()

      await expect.poll(() => codexCalls(env).length, { timeout: 40_000 }).toBe(1)
      expect(codexCalls(env)[0].argv).toContain('explain this project')
      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(await openDefaultMethod(page)).toHaveText('Codex')
      await expect
        .poll(() => settingsOnDisk(env).sessionMethods, { timeout: 20_000 })
        .toMatchObject({ defaultBackend: 'codex' })
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-28: the default is the agent the person chose last: never one the welcome shows by itself, as the one used last or on the jump back to sign it in, not even after another was picked by hand; and one set in Settings while the welcome stands aside for a sign-in stays, whatever was picked on the welcome before', async ({
    env
  }) => {
    test.setTimeout(180_000)
    const sessionMethods = {
      defaultBackend: 'claude',
      enabled: { claude: true, codex: true, agy: true }
    }
    firstRun(env, { hintsOff: true, sessionMethods })
    installCodexWithNoAccount(env)
    installAgy(env)
    codexThreadIn(env, env.workspaces.a, 'Codex one', 600)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const shown = welcome(page).locator('.wl-seg button.on')
      const toTheLastScreenWithCodexShownUnasked = async (): Promise<void> => {
        await advanceTo(page, 3)
        await expect(shown).toHaveText(/Codex.*last used/)
        await welcome(page).locator('button', { hasText: 'I’ll sign in later' }).click()
        await expectStep(page, 4)
      }
      await toTheLastScreenWithCodexShownUnasked()
      const ask = welcome(page).locator('.wl-ask input')
      await ask.fill('explain this project')
      await ask.press('Enter')
      await expectStep(page, 3)
      await expect(shown).toContainText('Codex')
      await page.keyboard.press('Escape')

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect.poll(() => settingsOnDisk(env).onboardingSeen, { timeout: 20_000 }).toBe(true)
      expect(settingsOnDisk(env).sessionMethods).toEqual(sessionMethods)
      await expect(emptyFolderButton(page)).toHaveText('＋ New Claude session')

      await showWelcomeAgain(page)
      await toTheLastScreenWithCodexShownUnasked()
      const tag = welcome(page).locator('.wl-agtag')
      await tag.click()
      await expect(tag).toContainText('Antigravity')
      await expect(primary(page)).toHaveText(/Resume “Codex one”/)
      await primary(page).click()
      await expectStep(page, 3)
      await expect(shown).toContainText('Codex')
      await page.keyboard.press('Escape')

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await expect(emptyFolderButton(page)).toHaveText('＋ New Antigravity session', {
        timeout: 20_000
      })
      await expect
        .poll(() => settingsOnDisk(env).sessionMethods, { timeout: 20_000 })
        .toEqual({ ...sessionMethods, defaultBackend: 'agy' })

      fs.writeFileSync(path.join(env.home, 'fake-codex-login-waits'), '')
      await showWelcomeAgain(page)
      await advanceTo(page, 3)
      await welcome(page).locator('.wl-seg button', { hasText: 'Codex' }).click()
      await expect(primary(page)).toHaveText(/Sign in to Codex/)
      await primary(page).click()
      await expect(page.locator('.wl-aside')).toBeVisible({ timeout: 20_000 })
      const defaultMethod = await openDefaultMethod(page)
      await defaultMethod.click()
      await agentRow(page, 'Claude').click()
      await expect(defaultMethod).toHaveText('Claude')
      await page.keyboard.press('Escape')
      await expect(page.locator('.settings-modal')).toHaveCount(0)
      await page.locator('.wl-aside button', { hasText: 'Back to the welcome' }).click()
      await expectStep(page, 3)
      await welcome(page).locator('.wl-skip').click()

      await expect(welcome(page)).toHaveCount(0, { timeout: 20_000 })
      await openDefaultMethod(page)
      await expect(defaultMethod).toHaveText('Claude')
      expect(settingsOnDisk(env).sessionMethods).toEqual(sessionMethods)
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030 CODEX§15
  test('T-OB-19: an account that has to sign in again is signed in again on screen 3, never shadowed by a second one', async ({
    env
  }) => {
    test.setTimeout(180_000)
    firstRun(env, { assist: null })
    installCodex(env)
    seedSettings(env, {
      accounts: [
        {
          name: 'me',
          kind: 'codex-home',
          enabled: true,
          fable: 'unknown',
          status: 'unverified',
          addedAt: 1
        }
      ]
    })
    codexThreadIn(env, env.workspaces.a, 'Codex one', 600)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await advanceTo(page, 3)
      await expect(welcome(page).locator('.wl-seg button.on')).toContainText('Codex')
      await expect(welcome(page).locator('.wl-sign')).toContainText('This signs “me” in again.')

      await primary(page).click()
      await expect
        .poll(() => fs.existsSync(path.join(env.userData, 'codex-homes', 'me', 'auth.json')), {
          timeout: 30_000
        })
        .toBe(true)
      await expectStep(page, 4)
      const accounts = settingsOnDisk(env).accounts as { name: string }[]
      expect(accounts.map((a) => a.name)).toEqual(['me'])
    } finally {
      await quitAndClose(app)
    }
  })

  // ADR-0030 CC§9
  test('T-OB-12: an upgrade from before Koloft Assist is never stopped by an Assist question; the butler row asks it, and Not now closes it', async ({
    env
  }) => {
    test.setTimeout(180_000)
    seedSettings(env, {
      onboardingSeen: true,
      assist: null,
      skipPermissionsAgreed: undefined
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      const assist = page.locator('.assist-modal')
      await expect(page.locator('.isl-sessions')).toBeVisible({ timeout: 30_000 })
      await page.waitForTimeout(BEAT_FOR_A_MODAL_THAT_MUST_NOT_OPEN_MS)
      await expect(assist).toHaveCount(0)

      await page.locator('.isl-butler .ws-tab', { hasText: 'Not set up — click to start' }).click()
      await expect(assist).toBeVisible({ timeout: 20_000 })
      await snap(page, 'T-OB-12')
      await assist.locator('button', { hasText: 'Not now' }).click()
      await expect(assist).toHaveCount(0)
      expect(settingsOnDisk(env).assist).toBeNull()
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-13: with no Codex and a slow Codex check, the Assist question from the butler row never offers Codex, before or after the check answers', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedSettings(env, { onboardingSeen: true, assist: null, skipPermissionsAgreed: false })
    const letTheCheckAnswer = codexMissingWhoseCheckAnswersOnlyWhenLetGo(env)

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page
        .locator('.isl-butler .ws-tab', { hasText: 'Not set up — click to start' })
        .click({ timeout: 20_000 })
      const assist = page.locator('.assist-modal')
      const choice = (name: string) =>
        assist.locator('.assist-setup .choice-t', { hasText: new RegExp(`^${name}$`) })
      await expect(choice('Claude')).toBeVisible({ timeout: 20_000 })

      await expectNoCodexWhileTheCheckIsOutNorAfter(
        page,
        letTheCheckAnswer,
        () => choice('Codex').count(),
        'a Codex choice'
      )
      await expect(choice('Claude')).toBeVisible()
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-22: in the Assist question from the butler row, with no account yet, only one sign-in or paste form shows at a time: Claude’s, Paste it, Codex’s or Antigravity’s, each opened closing the one before, and one opened while Claude’s sign-in runs taking its place', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    installAgy(env)
    seedSettings(env, { onboardingSeen: true, assist: null, accounts: [] })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await page
        .locator('.isl-butler .ws-tab', { hasText: 'Not set up — click to start' })
        .click({ timeout: 20_000 })
      const assist = page.locator('.assist-modal')
      const choice = (name: string): Locator =>
        assist.locator('.assist-setup .choice', {
          has: page.locator('.choice-t', { hasText: new RegExp(`^${name}$`) })
        })
      const onlyForm = async (title: string): Promise<void> => {
        await expect(assist.locator('.acct-add-title')).toHaveText([title])
      }

      await choice('Claude').click()
      await onlyForm('Sign in')
      await assist.getByRole('button', { name: 'Paste it' }).click()
      await onlyForm('Paste token')
      await choice('Codex').click()
      await onlyForm('Sign in to Codex')
      await choice('Antigravity').click()
      await onlyForm('Sign in to Antigravity')
      await assist.getByRole('button', { name: 'Paste it' }).click()
      await onlyForm('Paste token')
      await choice('Claude').click()
      await onlyForm('Sign in')

      await assist.getByPlaceholder('Name this account (e.g. work)').fill('work')
      await assist.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(assist.locator('.acct-login-state')).toBeVisible()
      await choice('Codex').click()
      await onlyForm('Sign in to Codex')
    } finally {
      await quitAndClose(app)
    }
  })

  test('T-OB-08: Settings ▸ Welcome is the help on demand, and Show welcome again opens the welcome at once, folders untouched', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedSettings(env, { onboardingSeen: true, hintsSeen: ['workbench'], hintsOff: true })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await page.waitForLoadState('domcontentloaded')
      await expect(sidebarFolders(page)).toHaveText(['ws-a', 'ws-b'], { timeout: 20_000 })

      await page.locator('.tb-ico[title="Settings"]').click()
      await expect(page.locator('.settings-modal')).toBeVisible({ timeout: 20_000 })
      await expect(page.locator('.set-ni').first()).toHaveText('Welcome')
      await page.locator('.set-ni', { hasText: 'Welcome' }).click()

      const pane = page.locator('.settings-modal .set-main')
      await expect(pane).toContainText('What Koloft does')
      await expect(pane).toContainText('Claude Code, Codex and Antigravity sessions')
      await expect(pane.locator('.wp-cards .wp-card')).toHaveCount(8)
      await expect(pane.locator('table.wp-diff tbody tr')).toHaveCount(7)
      await expect(pane.locator('table.wp-diff')).toContainText('Plain terminal')
      await snap(page, 'T-OB-08')

      await pane.locator('.set-row button.mini', { hasText: 'Reset tips' }).click()
      await expect.poll(() => settingsOnDisk(env).hintsOff, { timeout: 20_000 }).toBe(false)
      expect(settingsOnDisk(env).hintsSeen).toEqual([])

      await pane.locator('.set-row button.mini', { hasText: 'Show welcome again' }).click()
      await expect(page.locator('.settings-modal')).toHaveCount(0, { timeout: 20_000 })
      await expectStep(page, 1)
      await expect(sidebarFolders(page)).toHaveText(['ws-a', 'ws-b'])
    } finally {
      await quitAndClose(app)
    }
  })
})
