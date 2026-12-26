import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Page } from '@playwright/test'
import { CH } from '../../src/shared/ipcChannels'
import { test, expect, launchApp, quitAndClose } from './helpers/app'
import { installCodex, seedSettings, type E2EEnv } from './helpers/env'
import {
  REMOTE_HOST,
  REMOTE_WS_NAME,
  installFakeRemote,
  killFakeRemote,
  remoteDir,
  seedRemoteWorkspace,
  sshCommands
} from './helpers/remote'
import {
  centerTerm,
  clickAppMenuItem,
  focusOwner,
  holdAnimationFramesLikeABusyMachine,
  newSessionInWith,
  notesArea,
  releaseHeldFrames,
  resumedId,
  seedJsonl,
  sendShortcut,
  setNextSessionTitle,
  startSessionIn,
  waitBooted,
  waitForAllCalls,
  wsRows
} from './helpers/p1'
import { workbenchPanel } from './helpers/workbench'

test.afterEach(({ env }) => killFakeRemote(env))

const palette = (page: Page) => page.locator('.modal.palette')
const paletteRows = (page: Page) => palette(page).locator('.cb-row')
const hotRow = (page: Page) => palette(page).locator('.cb-row.hot')
const clickBesideThePalette = (page: Page): Promise<void> =>
  page.locator('.modal-backdrop').click({ position: { x: 5, y: 5 } })
const SIDEBAR_BUTTON = '.aux-ico.sb-toggle'
const TIME_FOR_THE_KEYBOARD_TO_MOVE_MS = 500

async function openPalette(app: ElectronApplication, page: Page): Promise<void> {
  await sendShortcut(app, 'shortcut:command-palette')
  await expect(palette(page)).toBeVisible()
  await expect(palette(page).getByRole('textbox', { name: 'Ask or jump' })).toBeFocused()
}

async function recordKeysSentTo(
  app: ElectronApplication,
  tabId: string
): Promise<() => Promise<string>> {
  type Main = typeof globalThis & { __keysSent: string[] }
  await app.evaluate(
    ({ ipcMain }, [channel, id]) => {
      const main = globalThis as Main
      main.__keysSent = []
      ipcMain.on(channel, (_e, tab: string, keys: string) => {
        if (tab === id) main.__keysSent.push(keys)
      })
    },
    [CH.terminal.write, tabId] as const
  )
  return () => app.evaluate(() => (globalThis as Main).__keysSent.join(''))
}

function codexCalls(env: E2EEnv): { argv: string[]; sessionId: string }[] {
  const file = path.join(env.home, 'fake-codex-calls.jsonl')
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as { argv: string[]; sessionId: string }]
      } catch {
        return []
      }
    })
}

test.describe('the command palette (⌘P) jumps to any session, workspace or action', () => {
  test('⌘P, a few letters, ↓ and ⏎ switch to a live session in another workspace; until ↓ no row is picked', async ({
    env
  }) => {
    test.setTimeout(120_000)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      setNextSessionTitle(env, 'Alpha palette target')
      await startSessionIn(page, 'ws-a')
      await expect(wsRows(page, 'ws-a')).toContainText('Alpha palette target')
      await startSessionIn(page, 'ws-b')
      await expect(wsRows(page, 'ws-b')).toHaveClass(/\bactive\b/)

      await openPalette(app, page)
      await page.keyboard.type('alpha palette')
      await expect(paletteRows(page)).toHaveCount(1)
      await expect(hotRow(page)).toHaveCount(0)
      await page.keyboard.press('ArrowDown')
      await expect(hotRow(page)).toContainText('Alpha palette target')
      await expect(hotRow(page).locator('.note')).toHaveText('ws-a · main')
      await page.keyboard.press('Enter')

      await expect(palette(page)).toHaveCount(0)
      await expect(wsRows(page, 'ws-a')).toHaveClass(/\bactive\b/)
      await expect(wsRows(page, 'ws-b')).not.toHaveClass(/\bactive\b/)
    } finally {
      await quitAndClose(app)
    }
  })

  test('it opens on one empty input with no list, Esc closes it, a word that matches nothing lights "Ask AI" for ⏎, an action row closes the palette before it opens its own dialog, and ⌘P over another dialog does nothing', async ({
    env
  }) => {
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      await openPalette(app, page)
      await expect(paletteRows(page)).toHaveCount(0)
      const startPill = palette(page).getByRole('button', { name: /^Ask AI/ })
      await expect(startPill).toBeDisabled()
      await page.keyboard.type('zzq')
      await expect(paletteRows(page)).toHaveCount(0)
      await expect(startPill).toBeEnabled()
      await expect(startPill).toHaveClass(/\bgo\b/)
      await expect(startPill).toContainText('⏎')
      await page.keyboard.press('Escape')
      await expect(palette(page)).toHaveCount(0)

      await openPalette(app, page)
      await page.keyboard.type('settings')
      await expect(paletteRows(page)).not.toHaveCount(0)
      await page.keyboard.press('ArrowDown')
      await expect(hotRow(page)).toHaveText(/^Settings…⌘,$/)
      await page.keyboard.press('Enter')
      await expect(palette(page)).toHaveCount(0)
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible()

      await expect(page.locator(SIDEBAR_BUTTON)).toHaveAttribute('aria-pressed', 'true')
      await sendShortcut(app, 'shortcut:command-palette')
      await sendShortcut(app, 'shortcut:toggle-sidebar')
      await expect(page.locator(SIDEBAR_BUTTON)).toHaveAttribute('aria-pressed', 'false')
      await expect(palette(page)).toHaveCount(0)
    } finally {
      await quitAndClose(app)
    }
  })

  test('⌘P opened before the session just clicked is on screen keeps every letter typed in it, also once the keyboard was handed back to a terminal earlier, and Esc then gives the keyboard to the session on screen', async ({
    app,
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await startSessionIn(page, 'ws-b')
    await expect(workbenchPanel(page)).toBeVisible()
    await clickAppMenuItem(app, page, 'toggle-browser')
    await expect(workbenchPanel(page)).toBeHidden()
    await expect.poll(() => focusOwner(page)).toBe('tui')
    const switchingMask = page.locator('.terminals > .empty')
    await expect(switchingMask).toHaveCount(0)

    await holdAnimationFramesLikeABusyMachine(page)
    await wsRows(page, 'ws-a').click()
    await expect(switchingMask).toBeVisible()
    await openPalette(app, page)
    await page.keyboard.type('sett')
    await releaseHeldFrames(page)
    await expect(switchingMask).toHaveCount(0)
    await page.keyboard.type('ings')
    await expect(palette(page).getByRole('textbox', { name: 'Ask or jump' })).toHaveValue(
      'settings'
    )

    const tabId = await wsRows(page, 'ws-a').getAttribute('data-tab-id')
    const typedIntoTheSession = await recordKeysSentTo(app, tabId!)
    await page.keyboard.press('Escape')
    await expect.poll(() => focusOwner(page)).toBe('tui')
    await page.keyboard.type('hello')
    await expect.poll(typedIntoTheSession).toBe('hello')
  })

  test('⌘P closed with nothing picked, by an Esc held down or by a click beside it, lets the owner type on where they were, in the session or in the note; the session never gets that Esc, nor what is typed while the Inbox hides it', async ({
    app,
    page
  }) => {
    test.setTimeout(120_000)
    const holdEsc = async (): Promise<void> => {
      await page.keyboard.down('Escape')
      await expect(palette(page)).toHaveCount(0)
      await page.keyboard.down('Escape')
      await page.keyboard.up('Escape')
    }
    const thinkAgainWith = async (close: () => Promise<void>): Promise<void> => {
      await openPalette(app, page)
      await page.keyboard.type('zz')
      await close()
      await expect(palette(page)).toHaveCount(0)
    }

    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    const tabId = await wsRows(page, 'ws-a').getAttribute('data-tab-id')
    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page)).toBe('tui')
    const typedIntoTheSession = await recordKeysSentTo(app, tabId!)

    await page.keyboard.type('fix the')
    await thinkAgainWith(holdEsc)
    await expect.poll(() => focusOwner(page)).toBe('tui')
    await page.keyboard.type(' login')
    await thinkAgainWith(() => clickBesideThePalette(page))
    await expect.poll(() => focusOwner(page)).toBe('tui')
    await page.keyboard.type(' page')
    await expect.poll(typedIntoTheSession).toBe('fix the login page')

    await sendShortcut(app, 'shortcut:focus-notes')
    await expect(notesArea(page)).toBeFocused()
    await page.keyboard.type('buy')
    await thinkAgainWith(holdEsc)
    await expect(notesArea(page)).toBeFocused()
    await page.keyboard.type(' milk')
    await expect(notesArea(page)).toHaveValue('buy milk')

    await page.locator('.ibx-entry').click()
    await expect(page.locator('.inbox-page')).toBeVisible()
    await expect.poll(() => focusOwner(page)).toBe('body')
    await thinkAgainWith(holdEsc)
    await page.waitForTimeout(TIME_FOR_THE_KEYBOARD_TO_MOVE_MS)
    await page.keyboard.type('unseen')
    expect(await typedIntoTheSession()).toBe('fix the login page')
  })

  test('the keyboard moved from ⌘P to the note by its shortcut stays in the note when a click beside ⌘P closes it', async ({
    app,
    page
  }) => {
    test.setTimeout(120_000)
    await waitBooted(page)
    await startSessionIn(page, 'ws-a')
    await centerTerm(page).click()
    await expect.poll(() => focusOwner(page)).toBe('tui')

    await openPalette(app, page)
    await sendShortcut(app, 'shortcut:focus-notes')
    await expect(notesArea(page)).toBeFocused()
    await clickBesideThePalette(page)
    await expect(palette(page)).toHaveCount(0)
    await page.waitForTimeout(TIME_FOR_THE_KEYBOARD_TO_MOVE_MS)
    await page.keyboard.type('milk')
    await expect(notesArea(page)).toHaveValue('milk')
  })

  test('a word that matches a long history lists the first batch of sessions, and ↓ past the last one or scrolling to the end brings in the rest', async ({
    env
  }) => {
    const SESSIONS = 120
    const FIRST_BATCH = 50
    for (let i = 0; i < SESSIONS; i++) seedJsonl(env, env.workspaces.a, { summary: `needle ${i}` })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      await openPalette(app, page)
      await page.keyboard.type('needle')
      await expect(paletteRows(page)).toHaveCount(FIRST_BATCH)

      for (let i = 0; i < FIRST_BATCH + 5; i++) await page.keyboard.press('ArrowDown')
      await expect(hotRow(page)).toContainText(/^needle \d+/)
      await expect(paletteRows(page)).toHaveCount(2 * FIRST_BATCH)

      const list = palette(page).locator('.pal-results')
      await expect
        .poll(async () => {
          await list.evaluate((el) => {
            el.scrollTop = el.scrollHeight
          })
          return paletteRows(page).count()
        })
        .toBe(SESSIONS)
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Koloft feature is found by a keyword in any language, even inside a sentence, and its row opens Settings on its own page; ⏎ before ↓ still asks AI', async ({
    env
  }) => {
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)

      await openPalette(app, page)
      await page.keyboard.type('帮我改一下快捷键')
      await expect(hotRow(page)).toHaveCount(0)
      await expect(palette(page).getByRole('button', { name: /^Ask AI/ })).toHaveClass(/\bgo\b/)
      await page.keyboard.press('ArrowDown')
      await expect(hotRow(page)).toHaveText('Settings ▸ Shortcuts')
      await page.keyboard.press('Enter')
      await expect(palette(page)).toHaveCount(0)
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await expect(settings.getByRole('tab', { selected: true })).toHaveText('Shortcuts')
      await page.keyboard.press('Escape')
      await expect(settings).toHaveCount(0)

      await sendShortcut(app, 'shortcut:open-settings')
      await expect(settings.getByRole('tab', { selected: true })).toHaveText('Accounts')
    } finally {
      await quitAndClose(app)
    }
  })

  test('⏎ on a cold remote row resumes it on its machine, the same as a click on the row', async ({
    env
  }) => {
    test.setTimeout(240_000)
    installFakeRemote(env)
    seedRemoteWorkspace(env)
    const seeded = seedJsonl(env, remoteDir(env), {
      root: path.join(env.userData, 'remote', REMOTE_HOST, 'projects'),
      cwd: remoteDir(env),
      summary: 'Yesterday on the build machine'
    })

    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      const row = wsRows(page, REMOTE_WS_NAME).first()
      await expect(row).toHaveClass(/\bcold\b/, { timeout: 30_000 })

      await openPalette(app, page)
      await page.keyboard.type(`${REMOTE_HOST} yesterday`)
      await expect(paletteRows(page)).toHaveCount(1)
      await page.keyboard.press('ArrowDown')
      await expect(hotRow(page)).toHaveClass(/\bcold\b/)
      await expect(hotRow(page).locator('.note')).toContainText(
        `${REMOTE_HOST}:${REMOTE_WS_NAME} · `
      )
      await page.keyboard.press('Enter')

      await expect(page.locator('.modal')).toHaveCount(0)
      const calls = await waitForAllCalls(env, 1, 90_000)
      const last = calls[calls.length - 1]
      expect(resumedId(last)).toBe(seeded)
      expect(last.cwd).toBe(remoteDir(env))
      expect(sshCommands(env).some((c) => /tabs\/[^"]+\.sh"?\s+start/.test(c))).toBe(true)
      await expect(row).not.toHaveClass(/\bcold\b/, { timeout: 60_000 })
    } finally {
      await quitAndClose(app)
    }
  })

  test('a Codex row carries the Codex mark when methods mix, and ⏎ on it resumes it in Codex', async ({
    env
  }) => {
    test.setTimeout(120_000)
    installCodex(env)
    seedSettings(env, { hintsOff: true })
    const app = await launchApp(env)
    try {
      const page = await app.firstWindow()
      await waitBooted(page)
      fs.writeFileSync(path.join(env.home, 'fake-codex-next-title'), 'Codex palette target')
      await newSessionInWith(page, 'ws-a', 'Codex')
      await expect.poll(() => codexCalls(env).length).toBe(1)
      const codexRow = wsRows(page, 'ws-a').filter({ hasText: 'Codex palette target' })
      await expect(codexRow).toHaveClass(/st-waiting/, { timeout: 30_000 })
      const started = codexCalls(env)[0].sessionId
      await sendShortcut(app, 'shortcut:close-tab')
      await expect(codexRow).toHaveClass(/\bcold\b/)
      await startSessionIn(page, 'ws-b', { method: 'Claude' })

      await openPalette(app, page)
      await page.keyboard.type('codex palette')
      await expect(paletteRows(page)).toHaveCount(1)
      await page.keyboard.press('ArrowDown')
      await expect(hotRow(page).getByRole('img', { name: 'Codex', exact: true })).toBeVisible()
      await expect(hotRow(page)).toHaveClass(/\bcold\b/)
      await page.keyboard.press('Enter')

      await expect(palette(page)).toHaveCount(0)
      await expect.poll(() => codexCalls(env).length).toBe(2)
      const resumed = codexCalls(env)[1]
      expect(resumed.argv).toContain('resume')
      expect(resumed.sessionId).toBe(started)
      await expect(codexRow).not.toHaveClass(/\bcold\b/, { timeout: 30_000 })
    } finally {
      await quitAndClose(app)
    }
  })
})
