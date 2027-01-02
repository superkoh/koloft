import { execFileSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import type { ElectronApplication, Locator, Page } from '@playwright/test'
import { ATTENTION_REASON } from '../../src/shared/types'
import { test as e2eTest, expect, launchApp, quitAndClose } from '../e2e/helpers/app'
import { seedSettings, type E2EEnv } from '../e2e/helpers/env'
import {
  FAKE_SESSION_TITLE,
  boundSessionId,
  centerTerm,
  focusOwner,
  notesArea,
  startSessionIn,
  terminalText,
  transcriptFile,
  waitBooted,
  wsRows
} from '../e2e/helpers/p1'
import {
  REPORT_WORDS,
  claudePrompts,
  openInBrowse,
  pageCommentBox,
  pageCommentButton,
  writeReport
} from '../e2e/helpers/workbench'
import {
  BROWSER,
  INSPECT_MODE_SETTLES_MS,
  PICKED_LABEL,
  PICK_PAGE,
  cdpEndpointOf,
  connectCdp,
  guestByUrl,
  newWebTab,
  openPickPage,
  typeInAddressBar
} from '../e2e/helpers/browser'
import { startEchoServer } from '../e2e/helpers/fixtureServer'
import {
  ABC_LAYOUT,
  COMMAND_FLAG,
  KEY_DELETE,
  KEY_ESCAPE,
  KEY_K,
  KEY_N,
  KEY_O,
  KEY_P,
  KEY_RETURN,
  KEY_SPACE,
  KEY_V,
  PINYIN_SIMPLIFIED,
  accessibilityTrusted,
  bannerShowing,
  bannerTexts,
  bareScreenPointOf,
  chooseOnBanner,
  bringFinderToFront,
  closeButtonCenter,
  dockBadgeDrawn,
  dockItemCenter,
  notificationCenterRunning,
  realClick,
  realDrag,
  realKey,
  typeNihao,
  screenPointInGuest,
  screenPointOf,
  screenshot,
  selectInputSource,
  windowBounds
} from './helpers/macInput'
import { recordTyping, type TypingRecording } from './helpers/typingRecorder'

function theOwnerIsAtTheMacSoRealFocusAloneSaysWhatTheySee(env: E2EEnv): void {
  fs.writeFileSync(env.launchEnv.KOLOFT_TEST_PRESENCE_FILE!, 'active')
}

const test = e2eTest.extend<{
  shown: {
    app: ElectronApplication
    page: Page
    recordTyping: (tabId: string) => Promise<void>
  }
}>({
  shown: async ({ env }, use, testInfo) => {
    seedSettings(env, { hintsOff: true })
    env.launchEnv.KOLOFT_TEST_REAL_WINDOW = '1'
    theOwnerIsAtTheMacSoRealFocusAloneSaysWhatTheySee(env)
    const app = await launchApp(env)
    const page = await app.firstWindow()
    await waitBooted(page)
    let typing: TypingRecording | undefined
    await use({
      app,
      page,
      recordTyping: async (tabId) => {
        typing = await recordTyping(app, page, tabId)
      }
    })
    if (testInfo.status !== testInfo.expectedStatus) {
      screenshot(testInfo.outputPath('failed-screen.png'))
      const body = await page
        .locator('body')
        .innerHTML()
        .catch((e: Error) => e.message)
      fs.writeFileSync(testInfo.outputPath('failed-dom.html'), body)
      await typing?.save(testInfo.outputPath('typing.jsonl'))
    }
    await quitAndClose(app)
  }
})

test.skip(
  process.env.KOLOFT_REAL_WINDOW !== '1',
  'real-window: set KOLOFT_REAL_WINDOW=1 only on a Mac whose screen this run may take over (scripts/real-window-mac.mjs)'
)

test.beforeAll(() => {
  expect(
    accessibilityTrusted(),
    'macOS drops every posted key and click unless the process running the tests has Accessibility'
  ).toBe(true)
})

// PLATFORM§52
const DOCK_NAME = 'Electron'
const palette = (page: Page) => page.locator('.modal.palette')
const DRAG_BY = { x: 160, y: 90 }
const ROOM_TO_DRAG_IN = { x: 40, y: 60, width: 760, height: 520 }
// PLATFORM§52
const MAC_DRAG_SLACK_PX = 6
const MACOS_ASKS_TO_ALLOW_NOTIFICATIONS = 'Notifications may include'
const TIME_FOR_COMING_BACK_TO_CLEAR_ANYTHING_MS = 3_000
const TIME_FOR_A_MENU_KEY_TO_LAND_MS = 1_500
const PAST_KOLOFTS_GUARD_AGAINST_REPEATING_A_NOTICE_MS = 6_000
const TIME_FOR_THE_AGENTS_CLICK_TO_LAND_IF_NOTHING_HELD_IT_MS = 1_000
const WELL_BEFORE_A_WORD_LEFT_OPEN_STOPS_HOLDING_MS = 3_000

async function allowNotificationsWhenMacOSAsks(shownAnyway: () => boolean): Promise<void> {
  await expect
    .poll(() => shownAnyway() || bannerShowing(MACOS_ASKS_TO_ALLOW_NOTIFICATIONS), {
      timeout: 30_000
    })
    .toBe(true)
  if (!bannerShowing(MACOS_ASKS_TO_ALLOW_NOTIFICATIONS)) return
  // PLATFORM§52
  expect(chooseOnBanner(MACOS_ASKS_TO_ALLOW_NOTIFICATIONS, 'Allow')).toBe('0')
  await expect.poll(() => bannerShowing(MACOS_ASKS_TO_ALLOW_NOTIFICATIONS)).toBe(false)
}

async function sessionIn(page: Page, ws: string): Promise<string> {
  await startSessionIn(page, ws)
  return (await wsRows(page, ws).first().getAttribute('data-tab-id')) ?? ''
}

function typeInSession(page: Page, tabId: string, line: string): Promise<void> {
  return page.evaluate(([id, text]) => window.api.terminal.write(id, text), [tabId, line])
}

function endTurn(page: Page, tabId: string): Promise<void> {
  return typeInSession(page, tabId, '/answer hi\r')
}

const windowFocused = (app: ElectronApplication): Promise<boolean> =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())

async function clickInto(app: ElectronApplication, target: Locator): Promise<void> {
  const point = await screenPointOf(app, target)
  realClick(point)
  await expect.poll(() => windowFocused(app)).toBe(true)
  realClick(point)
}

async function clickIntoTerminal(app: ElectronApplication, page: Page): Promise<void> {
  await clickInto(app, centerTerm(page))
  await expect.poll(() => focusOwner(page)).toBe('tui')
}

const textIn = (field: Locator): Promise<string> =>
  field.evaluate((el) => (el as HTMLInputElement).value ?? el.textContent ?? '')

async function typeAWordInto(field: Locator, fieldAfter: string): Promise<void> {
  typeNihao()
  realKey(KEY_SPACE)
  await expect.poll(() => textIn(field)).toBe(fieldAfter)
}

async function theNextWordComesOutWholeIn(
  field: Locator,
  clickIntoIt: () => Promise<void>,
  pageWhoseFieldLosesTheCaret: Page
): Promise<void> {
  await clickIntoIt()
  await expect(field).toBeFocused()
  await typeAWordInto(field, '你好')
  await pageWhoseFieldLosesTheCaret.focus('#name')
  await pageWhoseFieldLosesTheCaret.focus('#go')
  await typeAWordInto(field, '你好你好')
  await expect(field).toBeFocused()
}

async function goToBackground(app: ElectronApplication): Promise<void> {
  bringFinderToFront()
  await expect.poll(() => windowFocused(app)).toBe(false)
}

async function comeBackThroughTheDock(app: ElectronApplication): Promise<void> {
  realClick(dockItemCenter(DOCK_NAME))
  await expect.poll(() => windowFocused(app)).toBe(true)
}

const PROBE_LETTER_LEFT_IN_THE_LINE = /> n$/

async function switchToPinyinInTheSessionTerminal(
  app: ElectronApplication,
  page: Page,
  tabId: string
): Promise<void> {
  await goToBackground(app)
  // PLATFORM§52
  selectInputSource(PINYIN_SIMPLIFIED)
  await comeBackThroughTheDock(app)
  await clickIntoTerminal(app, page)
  const composing = centerTerm(page).locator('.composition-view.active')
  realKey(KEY_N)
  await expect(composing).toHaveCount(1)
  realKey(KEY_ESCAPE)
  await expect(composing).toHaveCount(0)
  realKey(KEY_DELETE)
  await expect
    .poll(async () => (await terminalText(page, tabId)).trimEnd())
    .not.toMatch(PROBE_LETTER_LEFT_IN_THE_LINE)
}

async function endATurnWhileInBackground(
  app: ElectronApplication,
  page: Page,
  tabId: string
): Promise<void> {
  await goToBackground(app)
  await endTurn(page, tabId)
}

async function promptsStartingWith(
  env: E2EEnv,
  page: Page,
  tabId: string,
  start: string
): Promise<string[]> {
  const sessionId = (await boundSessionId(page, tabId)) ?? ''
  return claudePrompts(transcriptFile(env.home, env.workspaces.a, sessionId)).filter((p) =>
    p.startsWith(start)
  )
}

test.describe('a real Mac screen: keys, mouse, Dock, banners and input methods as macOS itself delivers and draws them', () => {
  test('⌘P typed on the keyboard while the session terminal has focus opens the command palette through the app menu', async ({
    shown: { app, page }
  }, testInfo) => {
    await sessionIn(page, 'ws-a')
    await clickIntoTerminal(app, page)
    realKey(KEY_P, COMMAND_FLAG)
    await expect(palette(page)).toBeVisible()
    await expect(palette(page).getByRole('textbox', { name: 'Ask or jump' })).toBeFocused()
    screenshot(testInfo.outputPath('palette-open.png'))
  })

  // PLATFORM§7
  test('⌘⏎ typed on the keyboard in ⌘P, with a session open and Focus Mode ready on ⌘⏎, reaches the palette and starts the words, and Focus Mode stays off', async ({
    shown: { app, page }
  }) => {
    await sessionIn(page, 'ws-a')
    await clickIntoTerminal(app, page)
    realKey(KEY_P, COMMAND_FLAG)
    const field = palette(page).getByRole('textbox', { name: 'Ask or jump' })
    await expect(field).toBeFocused()
    await field.fill('read the readme')
    expect(
      await app.evaluate(
        ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('toggle-focus-mode')?.enabled
      )
    ).toBe(true)
    realKey(KEY_RETURN, COMMAND_FLAG)
    await expect(palette(page)).toHaveCount(0, { timeout: 30_000 })
    const terminalShown = (): Promise<boolean> =>
      page.evaluate(
        () => ((document.querySelector('.term-island') as HTMLElement | null)?.offsetWidth ?? 0) > 0
      )
    await page.waitForTimeout(TIME_FOR_A_MENU_KEY_TO_LAND_MS)
    expect(await terminalShown()).toBe(true)
  })

  test('⌘V in ⌘P with a screenshot on the clipboard, then with a picture file copied as Finder copies one, shows a picture each time and types nothing into the words', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    await sessionIn(page, 'ws-a')
    await clickIntoTerminal(app, page)
    realKey(KEY_P, COMMAND_FLAG)
    const field = palette(page).getByRole('textbox', { name: 'Ask or jump' })
    await expect(field).toBeFocused()
    const pictures = palette(page)
      .getByRole('list', { name: 'Pasted pictures' })
      .getByRole('listitem')

    const png = await app.evaluate(({ clipboard, nativeImage }) => {
      const side = 16
      const white = nativeImage.createFromBitmap(Buffer.alloc(side * side * 4, 255), {
        width: side,
        height: side
      })
      clipboard.writeImage(white)
      return clipboard.readImage().isEmpty() ? '' : white.toPNG().toString('base64')
    })
    expect(png).not.toBe('')
    realKey(KEY_V, COMMAND_FLAG)
    await expect(pictures).toHaveCount(1)

    const file = path.join(env.home, 'copied in Finder.png')
    fs.writeFileSync(file, Buffer.from(png, 'base64'))
    // PLATFORM§52
    await expect
      .poll(() => {
        execFileSync('osascript', ['-e', `set the clipboard to (POSIX file "${file}")`])
        return app.evaluate(({ clipboard }) => clipboard.read('public.file-url'))
      })
      .toContain(encodeURIComponent(path.basename(file)))
    realKey(KEY_V, COMMAND_FLAG)
    await expect(pictures).toHaveCount(2)
    await expect(field).toHaveValue('')
    screenshot(testInfo.outputPath('pasted-pictures.png'))
  })

  test('dragging the title bar with the mouse moves the window along with it', async ({
    shown: { app, page }
  }, testInfo) => {
    await sessionIn(page, 'ws-a')
    await app.evaluate(({ BrowserWindow }, bounds) => {
      BrowserWindow.getAllWindows()[0].setBounds(bounds)
    }, ROOM_TO_DRAG_IN)
    const before = await windowBounds(app)
    const from = await bareScreenPointOf(app, page.locator('.center-top'))
    realDrag(from, { x: from.x + DRAG_BY.x, y: from.y + DRAG_BY.y })
    await expect
      .poll(async () => {
        const after = await windowBounds(app)
        const missedBy = Math.max(
          Math.abs(after.x - before.x - DRAG_BY.x),
          Math.abs(after.y - before.y - DRAG_BY.y)
        )
        return missedBy <= MAC_DRAG_SLACK_PX
      })
      .toBe(true)
    screenshot(testInfo.outputPath('window-moved.png'))
  })

  test('a session that asks the owner while Koloft is in the background draws its count on the Dock icon; coming back keeps the count, and only the answer clears it', async ({
    shown: { app, page }
  }, testInfo) => {
    const tabId = await sessionIn(page, 'ws-a')
    await goToBackground(app)
    await typeInSession(page, tabId, '/bash echo hi\r')
    await allowNotificationsWhenMacOSAsks(() => dockBadgeDrawn(DOCK_NAME) === '1')
    await expect.poll(() => dockBadgeDrawn(DOCK_NAME)).toBe('1')
    screenshot(testInfo.outputPath('dock-badge.png'))
    await comeBackThroughTheDock(app)
    await page.waitForTimeout(TIME_FOR_COMING_BACK_TO_CLEAR_ANYTHING_MS)
    expect(dockBadgeDrawn(DOCK_NAME)).toBe('1')
    await typeInSession(page, tabId, '1')
    await expect.poll(() => dockBadgeDrawn(DOCK_NAME)).toBe('')
  })

  test('the red button clicked with the mouse only hides the window: its session goes on working, and a click on the Dock icon shows that same window again', async ({
    shown: { app, page }
  }, testInfo) => {
    const tabId = await sessionIn(page, 'ws-a')
    const windows = (): Promise<{ id: number; visible: boolean }[]> =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => ({ id: w.webContents.id, visible: w.isVisible() }))
      )
    const [before] = await windows()
    realClick(await closeButtonCenter(app))
    await expect.poll(windows).toEqual([{ id: before.id, visible: false }])
    screenshot(testInfo.outputPath('window-hidden.png'))
    await typeInSession(page, tabId, '/answer while-hidden\r')
    const unwrapped = async (): Promise<string> =>
      (await terminalText(page, tabId)).replace(/\s+/g, '')
    await expect.poll(unwrapped).toContain('answered:while-hidden')
    await comeBackThroughTheDock(app)
    expect(await windows()).toEqual([{ id: before.id, visible: true }])
    screenshot(testInfo.outputPath('window-back.png'))
  })

  // PLATFORM§5
  test('closing the window while it is in fullscreen leaves fullscreen and hides it, so the desktop shows rather than a black screen, and a click on the Dock icon brings it back in fullscreen', async ({
    shown: { app, page }
  }, testInfo) => {
    await sessionIn(page, 'ws-a')
    const look = (): Promise<{ visible: boolean; fullScreen: boolean }[]> =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => ({
          visible: w.isVisible(),
          fullScreen: w.isFullScreen()
        }))
      )
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setFullScreen(true))
    await expect.poll(look, { timeout: 15_000 }).toEqual([{ visible: true, fullScreen: true }])
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(look, { timeout: 15_000 }).toEqual([{ visible: false, fullScreen: false }])
    screenshot(testInfo.outputPath('fullscreen-closed.png'))
    await comeBackThroughTheDock(app)
    await expect.poll(look, { timeout: 15_000 }).toEqual([{ visible: true, fullScreen: true }])
  })

  test('a turn that ends while Koloft is in the background shows a macOS banner naming the session and what happened, once macOS has asked and been told Allow', async ({
    shown: { app, page }
  }, testInfo) => {
    // PLATFORM§52
    test.skip(!notificationCenterRunning(), 'this Mac runs no Notification Center to draw banners')
    const first = await sessionIn(page, 'ws-a')
    const second = await sessionIn(page, 'ws-b')
    await endATurnWhileInBackground(app, page, first)
    await allowNotificationsWhenMacOSAsks(() => bannerTexts().includes(FAKE_SESSION_TITLE))
    expect(await windowFocused(app)).toBe(false)
    await endTurn(page, second)
    await expect
      .poll(() => bannerTexts(), { timeout: 30_000 })
      .toContain('turn done — your move · ws-b')
    expect(bannerTexts()).toContain(FAKE_SESSION_TITLE)
    screenshot(testInfo.outputPath('banner.png'))
  })

  test('a session’s notification leaves Notification Center once its tab has been on screen in the focused window: coming back with one session showing takes out its notification and leaves the other’s, until that tab is opened too', async ({
    shown: { app, page }
  }, testInfo) => {
    // PLATFORM§52
    test.skip(
      !notificationCenterRunning(),
      'this Mac runs no Notification Center to hold notifications'
    )
    const inNotificationCenter = (): Promise<string[]> =>
      app.evaluate(async ({ Notification }) =>
        (await Notification.getHistory()).map((n) => n.body).sort()
      )
    const turnDoneIn = (ws: string): string => `${ATTENTION_REASON['turn-done']} · ${ws}`
    const first = await sessionIn(page, 'ws-a')
    const second = await sessionIn(page, 'ws-b')
    await expect(wsRows(page, 'ws-b').first()).toHaveClass(/\bactive\b/)
    await endATurnWhileInBackground(app, page, first)
    await allowNotificationsWhenMacOSAsks(() => bannerTexts().includes(FAKE_SESSION_TITLE))
    await app.evaluate(({ Notification }) => Notification.removeAll())
    await page.waitForTimeout(PAST_KOLOFTS_GUARD_AGAINST_REPEATING_A_NOTICE_MS)
    await endTurn(page, first)
    await endTurn(page, second)
    await expect
      .poll(inNotificationCenter, { timeout: 30_000 })
      .toEqual([turnDoneIn('ws-a'), turnDoneIn('ws-b')])
    await comeBackThroughTheDock(app)
    await expect.poll(inNotificationCenter).toEqual([turnDoneIn('ws-a')])
    screenshot(testInfo.outputPath('one-withdrawn.png'))
    await wsRows(page, 'ws-a').first().click()
    await expect.poll(inNotificationCenter).toEqual([])
  })

  test('with macOS Pinyin, Return while composing puts the letters in the line without sending it, and Space picks 你好 for the next Return to send', async ({
    shown: { app, page, recordTyping },
    env
  }, testInfo) => {
    const tabId = await sessionIn(page, 'ws-a')
    try {
      await recordTyping(tabId)
      await switchToPinyinInTheSessionTerminal(app, page, tabId)
      typeNihao()
      realKey(KEY_RETURN)
      await expect.poll(async () => (await terminalText(page, tabId)).trimEnd()).toMatch(/> nihao$/)
      typeNihao()
      realKey(KEY_SPACE)
      await expect.poll(async () => (await terminalText(page, tabId)).trimEnd()).toMatch(/你好$/)
      realKey(KEY_RETURN)
      await expect.poll(() => promptsStartingWith(env, page, tabId, 'nihao')).toEqual(['nihao你好'])
      screenshot(testInfo.outputPath('pinyin-sent.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
    }
  })

  // PLATFORM§10
  test('with macOS Pinyin, a word half typed in one session survives another session’s agent clicking into a field of its Workbench page; the click lands once the word is picked', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    await sessionIn(page, 'ws-a')
    const browser = await connectCdp(page, await cdpEndpointOf(env))
    const typing = await sessionIn(page, 'ws-b')
    try {
      const driven = await browser.contexts()[0].newPage()
      await driven.goto(server.page('/form', '<body><input id="name"></body>'))
      await switchToPinyinInTheSessionTerminal(app, page, typing)
      const before = (await terminalText(page, typing)).trimEnd()
      typeNihao()
      const clicked = driven.click('#name')
      await page.waitForTimeout(TIME_FOR_THE_AGENTS_CLICK_TO_LAND_IF_NOTHING_HELD_IT_MS)
      realKey(KEY_SPACE)
      await expect
        .poll(async () =>
          (await terminalText(page, typing)).trimEnd().slice(before.length).replace(/\s/g, '')
        )
        .toBe('你好')
      await clicked
      expect(await driven.evaluate(() => document.activeElement?.id)).toBe('name')
      screenshot(testInfo.outputPath('pinyin-kept.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
      await browser.close().catch(() => {})
      await server.close()
    }
  })

  // PLATFORM§10
  test('with macOS Pinyin, a word half typed in a field of a Workbench page — a one-line field, a field inside another site’s frame — survives another session’s agent clicking into a field of its own page; the click lands once the word is picked', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    await sessionIn(page, 'ws-a')
    const browser = await connectCdp(page, await cdpEndpointOf(env))
    const centerSession = await sessionIn(page, 'ws-b')
    try {
      const driven = await browser.contexts()[0].newPage()
      await driven.goto(server.page('/form', '<body><input id="name"><input id="other"></body>'))
      server.page('/another-sites-field', '<input>')
      const url = server.page(
        '/own',
        '<body><input id="line"><br>' +
          `<iframe id="framed" src="${server.localhostUrl('/another-sites-field')}"></iframe></body>`
      )
      await newWebTab(page)
      await typeInAddressBar(page, url)
      const own = await guestByUrl(app, url)
      await switchToPinyinInTheSessionTerminal(app, page, centerSession)
      for (const [field, agentsField] of [
        [own.locator('#line'), 'name'],
        [own.frameLocator('#framed').locator('input'), 'other']
      ] as const) {
        realClick(await screenPointInGuest(app, page, field))
        await expect(field).toBeFocused()
        typeNihao()
        const clicked = driven.click(`#${agentsField}`)
        await page.waitForTimeout(TIME_FOR_THE_AGENTS_CLICK_TO_LAND_IF_NOTHING_HELD_IT_MS)
        realKey(KEY_SPACE)
        await expect.poll(() => textIn(field)).toBe('你好')
        const picked = Date.now()
        await clicked
        expect(Date.now() - picked).toBeLessThan(WELL_BEFORE_A_WORD_LEFT_OPEN_STOPS_HOLDING_MS)
        expect(await driven.evaluate(() => document.activeElement?.id)).toBe(agentsField)
      }
      screenshot(testInfo.outputPath('pinyin-kept-in-page.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
      await browser.close().catch(() => {})
      await server.close()
    }
  })

  // PLATFORM§10
  test('with macOS Pinyin, a word typed in one session after another session’s agent moves its page’s caret out of a field — to a button, to nowhere, out of a shadow root or a frame, by sending the form, or disabling the field as it leaves — comes out as the picked word', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    await sessionIn(page, 'ws-a')
    const browser = await connectCdp(page, await cdpEndpointOf(env))
    const typing = await sessionIn(page, 'ws-b')
    const typedSince = async (before: string): Promise<string> =>
      (await terminalText(page, typing)).trimEnd().slice(before.length).replace(/\s/g, '')
    const typeAWord = async (): Promise<void> => {
      const before = (await terminalText(page, typing)).trimEnd()
      typeNihao()
      realKey(KEY_SPACE)
      await expect.poll(() => typedSince(before)).toBe('你好')
    }
    try {
      const driven = await browser.contexts()[0].newPage()
      await driven.goto(
        server.page(
          '/form',
          '<body><form action="/form"><input id="name"><button type="button" id="go">go</button></form><div id="boxed"></div>' +
            '<iframe id="framed" srcdoc="&lt;input&gt;"></iframe>' +
            '<script>document.getElementById("boxed").attachShadow({ mode: "open" }).innerHTML = "<input>"</script></body>'
        )
      )
      await switchToPinyinInTheSessionTerminal(app, page, typing)

      await driven.focus('#name')
      await driven.focus('#go')
      await typeAWord()

      await driven.focus('#name')
      await driven.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
      await typeAWord()

      await driven.evaluate(() =>
        document.getElementById('boxed')?.shadowRoot?.querySelector('input')?.focus()
      )
      await driven.focus('#go')
      await typeAWord()

      await driven.focus('#name')
      await Promise.all([driven.waitForEvent('load'), driven.press('#name', 'Enter')])
      await typeAWord()

      await driven.focus('#name')
      await driven.evaluate(() => {
        ;(document.getElementById('name') as HTMLInputElement).disabled = true
        document.getElementById('go')?.focus()
      })
      await typeAWord()

      await driven.frameLocator('#framed').locator('input').focus()
      await driven.focus('#go')
      await typeAWord()
      screenshot(testInfo.outputPath('pinyin-whole.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
      await browser.close().catch(() => {})
      await server.close()
    }
  })

  // PLATFORM§10
  test('with macOS Pinyin, a word typed in the workspace note, and one typed in the Workbench address bar, after a session’s agent moves its page’s caret out of a field to a button comes out as the picked word after the words already there, and the field keeps the caret', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    await sessionIn(page, 'ws-a')
    const browser = await connectCdp(page, await cdpEndpointOf(env))
    const centerSession = await sessionIn(page, 'ws-b')
    try {
      const driven = await browser.contexts()[0].newPage()
      await driven.goto(
        server.page(
          '/form',
          '<body><input id="name"><button type="button" id="go">go</button></body>'
        )
      )
      await switchToPinyinInTheSessionTerminal(app, page, centerSession)
      const note = notesArea(page)
      await theNextWordComesOutWholeIn(note, () => clickInto(app, note), driven)
      screenshot(testInfo.outputPath('pinyin-whole-in-note.png'))
      await newWebTab(page)
      const addressBar = page.locator(BROWSER.addressField).filter({ visible: true })
      await theNextWordComesOutWholeIn(addressBar, () => clickInto(app, addressBar), driven)
      screenshot(testInfo.outputPath('pinyin-whole-in-address-bar.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
      await browser.close().catch(() => {})
      await server.close()
    }
  })

  // PLATFORM§10
  test('with macOS Pinyin, a word typed in a Workbench page — in a one-line field, a text area, an editable block, a field inside another site’s frame — after another session’s agent moves its page’s caret out of a field to a button comes out as the picked word after the words already there, and the field keeps the caret', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    await sessionIn(page, 'ws-a')
    const browser = await connectCdp(page, await cdpEndpointOf(env))
    const centerSession = await sessionIn(page, 'ws-b')
    try {
      const driven = await browser.contexts()[0].newPage()
      await driven.goto(
        server.page(
          '/form',
          '<body><input id="name"><button type="button" id="go">go</button></body>'
        )
      )
      server.page('/another-sites-field', '<input>')
      const url = server.page(
        '/own',
        '<body><input id="line"><br><textarea id="lines"></textarea>' +
          '<div id="block" contenteditable style="min-height:2em;border:1px solid"></div>' +
          `<iframe id="framed" src="${server.localhostUrl('/another-sites-field')}"></iframe></body>`
      )
      await newWebTab(page)
      await typeInAddressBar(page, url)
      const own = await guestByUrl(app, url)
      await switchToPinyinInTheSessionTerminal(app, page, centerSession)
      for (const field of [
        own.locator('#line'),
        own.locator('#lines'),
        own.locator('#block'),
        own.frameLocator('#framed').locator('input')
      ])
        await theNextWordComesOutWholeIn(
          field,
          async () => realClick(await screenPointInGuest(app, page, field)),
          driven
        )
      screenshot(testInfo.outputPath('pinyin-whole-in-page.png'))
    } finally {
      selectInputSource(ABC_LAYOUT)
      await browser.close().catch(() => {})
      await server.close()
    }
  })

  test('with macOS Pinyin, after words of an HTML file’s page are selected with the real mouse and ✎ comment is clicked, the word typed next comes out as the picked word in the comment box, not in the page, and the words stay selected in the page', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const report = writeReport(env.workspaces.a)
    const tabId = await sessionIn(page, 'ws-a')
    await openInBrowse(page, report)
    const guest = await guestByUrl(app, '/docs/report.html')
    await guest.evaluate(() => {
      const heard = { keys: 0 }
      Object.assign(window, { heard })
      addEventListener('keydown', () => heard.keys++, true)
    })
    try {
      await switchToPinyinInTheSessionTerminal(app, page, tabId)
      const field = guest.locator('#field')
      realClick(await screenPointInGuest(app, page, field))
      await expect(field).toBeFocused()

      const words = guest.locator('#limit')
      const middle = await screenPointInGuest(app, page, words)
      const half = (await words.boundingBox())!.width / 2 - 1
      realDrag({ x: middle.x - half, y: middle.y }, { x: middle.x + half, y: middle.y })
      const selected = (): Promise<string> => guest.evaluate(() => String(window.getSelection()))
      await expect.poll(selected).toBe(REPORT_WORDS)
      const button = pageCommentButton(page)
      await expect(button).toBeEnabled()
      screenshot(testInfo.outputPath('comment-button.png'))

      realClick(await screenPointOf(app, button))
      const note = pageCommentBox(page).locator('textarea')
      await expect(note).toBeFocused()
      await typeAWordInto(note, '你好')
      screenshot(testInfo.outputPath('comment-box.png'))
      expect(await selected()).toBe(REPORT_WORDS)
      await expect(field).toHaveValue('')
      expect(await guest.evaluate('window.heard.keys')).toBe(0)
    } finally {
      selectInputSource(ABC_LAYOUT)
    }
  })

  test('an element picked with the real mouse lands in the session, and the words typed next on the real keyboard go to the session, not the page', async ({
    shown: { app, page },
    env
  }, testInfo) => {
    const server = await startEchoServer()
    try {
      const tabId = await sessionIn(page, 'ws-a')
      const url = server.page('/pick', PICK_PAGE)
      const guest = await openPickPage(app, page, url)
      await clickIntoTerminal(app, page)

      realClick(await screenPointOf(app, page.locator(BROWSER.pickButton)))
      await expect(page.locator(BROWSER.pickButton)).toHaveAttribute('aria-pressed', 'true')
      await page.waitForTimeout(INSPECT_MODE_SETTLES_MS)
      realClick(await screenPointInGuest(app, page, guest.locator('#buy')))
      await expect(page.locator(BROWSER.pickButton)).toHaveAttribute('aria-pressed', 'false')
      await expect.poll(() => focusOwner(page)).toBe('tui')
      realKey(KEY_O)
      realKey(KEY_K)
      realKey(KEY_RETURN)

      await expect
        .poll(() => promptsStartingWith(env, page, tabId, 'Element picked'), { timeout: 30_000 })
        .toHaveLength(1)
      const [prompt] = await promptsStartingWith(env, page, tabId, 'Element picked')
      expect(prompt).toContain(`Element: ${PICKED_LABEL}`)
      expect(prompt.endsWith('ok')).toBe(true)
      expect(await guest.evaluate('window.clicks')).toBe(0)
      screenshot(testInfo.outputPath('picked.png'))
    } finally {
      await server.close()
    }
  })
})
